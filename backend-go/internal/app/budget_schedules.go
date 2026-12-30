package app

// Scheduled budget changes: a plan sets a GitHub budget to other amounts at set
// times (Python services/budget_schedules.py, which describes the format of
// data/budget_schedules.json). The file is shared with Python.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"iter"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"
	_ "time/tzdata" // the runtime image has no time zone database

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

const (
	repeatOnce    = "once"
	repeatWeekly  = "weekly"
	repeatMonthly = "monthly"

	scheduleActive    = "active"
	schedulePaused    = "paused"
	scheduleCompleted = "completed"

	scheduleMaxSteps          = 12
	scheduleMaxHistory        = 50
	scheduleMaxYearsAhead     = 5
	scheduleEarliestDayOfEnd  = -10
	scheduleCheckEvery        = 20 * time.Second
	scheduleOnceLayout        = "2006-01-02T15:04"
	scheduleTargetUser        = "user"
	scheduleTargetBudget      = "budget"
	scheduleUpcomingCount     = 6
	scheduleNothingToRestore  = "nothing_to_restore"
	scheduleNotFoundCode      = "schedule_not_found"
	scheduleAlreadyExistsCode = "schedule_exists"
	scheduleCompletedCode     = "schedule_completed"
)

var (
	scheduleRetry = []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute, time.Hour}
	scheduleClock = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)

	scheduleNow     = func() time.Time { return time.Now().UTC() }
	schedulesFileMu sync.Mutex
	// schedulesRunning is held while a step runs, so a plan is never changed halfway through one.
	schedulesRunning sync.Mutex
)

// scheduleError is a rejected plan: the code the UI translates.
type scheduleError string

func (e scheduleError) Error() string { return string(e) }

// scheduleBlocked is a step that must not run (rights or limit); it is skipped, not retried.
type scheduleBlocked string

func (e scheduleBlocked) Error() string { return string(e) }

type scheduleStep struct {
	At   string `json:"at,omitempty"`
	Day  *int   `json:"day,omitempty"`
	Time string `json:"time,omitempty"`
	// nil puts back the amount the budget had before the plan changed it.
	Amount *float64 `json:"amount"`
}

type scheduleTarget struct {
	Type     string `json:"type"`
	Login    string `json:"login,omitempty"`
	BudgetID string `json:"budget_id,omitempty"`
	Scope    string `json:"scope"`
	Name     string `json:"name"`
}

type scheduleAuthority struct {
	Admin    bool   `json:"admin"`
	Login    string `json:"login"`
	AuthType string `json:"auth_type"`
	Org      string `json:"org"`
}

type scheduleNext struct {
	At   string `json:"at"`
	Step int    `json:"step"`
}

type scheduleOriginal struct {
	Amount *float64 `json:"amount"`
}

type scheduleAttempt struct {
	Attempts int    `json:"attempts"`
	At       string `json:"at"`
	Error    string `json:"error"`
}

type scheduleRun struct {
	At             string   `json:"at"`
	ScheduledFor   string   `json:"scheduled_for"`
	Step           int      `json:"step"`
	Status         string   `json:"status"`
	Amount         *float64 `json:"amount,omitempty"`
	PreviousAmount *float64 `json:"previous_amount,omitempty"`
	Error          string   `json:"error,omitempty"`
}

type scheduleDefinition struct {
	Repeat   string         `json:"repeat"`
	Timezone string         `json:"timezone"`
	Steps    []scheduleStep `json:"steps"`
	Until    string         `json:"until"`
	Note     string         `json:"note"`
}

type budgetSchedule struct {
	ID         string         `json:"id"`
	Enterprise string         `json:"enterprise"`
	Target     scheduleTarget `json:"target"`
	scheduleDefinition
	Authority scheduleAuthority `json:"authority"`
	Status    string            `json:"status"`
	Next      *scheduleNext     `json:"next"`
	Original  *scheduleOriginal `json:"original,omitempty"`
	Retry     *scheduleAttempt  `json:"retry,omitempty"`
	History   []scheduleRun     `json:"history"`
	CreatedBy string            `json:"created_by"`
	CreatedAt string            `json:"created_at"`
	UpdatedBy string            `json:"updated_by"`
	UpdatedAt string            `json:"updated_at"`
}

// scheduleInput is what the user entered.
type scheduleInput struct {
	scheduleDefinition
	StartNow bool `json:"start_now"`
}

// scheduleOps is the GitHub access of plans. scheduleBlocked skips the step, any other error retries it.
type scheduleOps struct {
	// read returns the budget as GitHub reports it now, nil when a user has no individual budget.
	read func(ctx context.Context, plan *budgetSchedule) (jx.M, error)
	// check refuses an amount the plan's authority may not set (only asked for increases).
	check func(ctx context.Context, plan *budgetSchedule, amount float64) error
	// write sets the amount; nil removes the individual budget the plan had created.
	write func(ctx context.Context, plan *budgetSchedule, current jx.M, amount *float64) error
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

func schedulesFile() string { return dataPath("budget_schedules.json") }

func loadSchedules() ([]*budgetSchedule, error) {
	raw, err := os.ReadFile(schedulesFile())
	if errors.Is(err, os.ErrNotExist) {
		return []*budgetSchedule{}, nil
	}
	if err != nil {
		return nil, err
	}
	var stored struct {
		Schedules []*budgetSchedule `json:"schedules"`
	}
	if err := json.Unmarshal(raw, &stored); err != nil {
		return nil, err
	}
	return stored.Schedules, nil
}

func findSchedule(schedules []*budgetSchedule, id string) *budgetSchedule {
	for _, plan := range schedules {
		if plan.ID == id {
			return plan
		}
	}
	return nil
}

// updateSchedules saves the plans unless change returns an error.
func updateSchedules(change func(schedules *[]*budgetSchedule) error) (err error) {
	schedulesFileMu.Lock()
	defer schedulesFileMu.Unlock()
	withFlock(strings.TrimSuffix(schedulesFile(), ".json")+".lock", func() {
		var schedules []*budgetSchedule
		if schedules, err = loadSchedules(); err != nil {
			return
		}
		if err = change(&schedules); err == nil {
			err = jx.WriteJSON(schedulesFile(), map[string]any{"schedules": schedules})
		}
	})
	return err
}

func updateSchedulePlan(id string, change func(plan *budgetSchedule) error) (plan *budgetSchedule, err error) {
	err = updateSchedules(func(schedules *[]*budgetSchedule) error {
		if plan = findSchedule(*schedules, id); plan == nil {
			return scheduleError(scheduleNotFoundCode)
		}
		return change(plan)
	})
	return plan, err
}

func (p *budgetSchedule) targetKey() string {
	name := p.Target.BudgetID
	if p.Target.Type == scheduleTargetUser {
		name = strings.ToLower(p.Target.Login)
	}
	return strings.Join([]string{strings.ToLower(p.Enterprise), p.Target.Type, name}, "\x00")
}

// ---------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------

type occurrence struct {
	at   time.Time
	step int
}

func (o *occurrence) next() *scheduleNext {
	if o == nil {
		return nil
	}
	return &scheduleNext{At: jx.ISO(o.at), Step: o.step}
}

func (n *scheduleNext) occurrence() occurrence {
	at, _ := jx.ParseISO(n.At)
	return occurrence{at.UTC(), n.Step}
}

func scheduleZone(name string) (*time.Location, error) {
	if name == "" || name == "Local" {
		return nil, scheduleError("invalid_timezone")
	}
	zone, err := time.LoadLocation(name)
	if err != nil {
		return nil, scheduleError("invalid_timezone")
	}
	return zone, nil
}

// scheduleTime is the moment of a wall-clock time on the day that date names.
func scheduleTime(date time.Time, clock string, zone *time.Location) time.Time {
	parsed, _ := time.Parse("15:04", clock)
	return time.Date(date.Year(), date.Month(), date.Day(), parsed.Hour(), parsed.Minute(), 0, 0, zone).UTC()
}

// scheduleMonthDay is a day of the month offset months after first; short months use their last day.
func scheduleMonthDay(first time.Time, offset, day int) time.Time {
	month := first.AddDate(0, offset, 0)
	last := month.AddDate(0, 1, -1).Day()
	if day > 0 {
		return month.AddDate(0, 0, min(day, last)-1)
	}
	return month.AddDate(0, 0, last+day)
}

// cycles yields the plan's cycles in order, from the one that can still be running at around.
func (d *scheduleDefinition) cycles(around time.Time) iter.Seq[[]occurrence] {
	return func(yield func([]occurrence) bool) {
		zone, err := scheduleZone(d.Timezone)
		if err != nil {
			return
		}
		if d.Repeat == repeatOnce {
			cycle := []occurrence{}
			for index, step := range d.Steps {
				date, _ := time.Parse("2006-01-02", step.At[:10])
				cycle = append(cycle, occurrence{scheduleTime(date, step.At[11:], zone), index})
			}
			yield(cycle)
			return
		}
		local := around.In(zone)
		today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
		monday := today.AddDate(0, 0, -(int(today.Weekday())+6)%7)
		firstOfMonth := today.AddDate(0, 0, 1-today.Day())
		dayOf := func(period int, step scheduleStep) time.Time {
			if d.Repeat == repeatMonthly {
				return scheduleMonthDay(firstOfMonth, period, *step.Day)
			}
			return monday.AddDate(0, 0, 7*period+*step.Day)
		}
		for start := -1; ; start++ {
			firstDay := dayOf(start, d.Steps[0])
			if d.Until != "" && firstDay.Format("2006-01-02") > d.Until {
				return
			}
			cycle := []occurrence{{scheduleTime(firstDay, d.Steps[0].Time, zone), 0}}
			period := start
			for index, step := range d.Steps[1:] {
				at := scheduleTime(dayOf(period, step), step.Time, zone)
				if !at.After(cycle[index].at) {
					period++
					at = scheduleTime(dayOf(period, step), step.Time, zone)
				}
				cycle = append(cycle, occurrence{at, index + 1})
			}
			if !yield(cycle) {
				return
			}
		}
	}
}

func (d *scheduleDefinition) after(moment time.Time) iter.Seq[occurrence] {
	return func(yield func(occurrence) bool) {
		for cycle := range d.cycles(moment) {
			for _, o := range cycle {
				if o.at.After(moment) && !yield(o) {
					return
				}
			}
		}
	}
}

func (d *scheduleDefinition) firstAfter(moment time.Time) *occurrence {
	for o := range d.after(moment) {
		return &o
	}
	return nil
}

// firstRun is the first step of the next cycle, or with startNow the step that applies at this moment.
func (d *scheduleDefinition) firstRun(now time.Time, startNow bool) *occurrence {
	for cycle := range d.cycles(now) {
		if cycle[0].at.After(now) {
			return &cycle[0]
		}
		if startNow && (d.Repeat == repeatOnce || cycle[len(cycle)-1].at.After(now)) {
			for _, o := range slices.Backward(cycle) {
				if !o.at.After(now) {
					return &o
				}
			}
		}
	}
	return nil
}

func inOrder(cycle []occurrence) bool {
	for i := 1; i < len(cycle); i++ {
		if !cycle[i-1].at.Before(cycle[i].at) {
			return false
		}
	}
	return true
}

func (d *scheduleDefinition) checkTimes(now time.Time) error {
	unlimited := *d
	unlimited.Until = ""
	var previous []occurrence
	count := 0
	for cycle := range unlimited.cycles(now) {
		last := cycle[len(cycle)-1].at
		if d.Repeat == repeatOnce {
			if !inOrder(cycle) {
				return scheduleError("steps_order")
			}
			if last.Year() > now.Year()+scheduleMaxYearsAhead {
				return scheduleError("invalid_step")
			}
			return nil
		}
		if !inOrder(cycle) || (previous != nil && !previous[len(previous)-1].at.Before(cycle[0].at)) {
			return scheduleError("steps_overlap")
		}
		previous = cycle
		// 14 months include every length of month there is in a year.
		if count++; count == 14 {
			break
		}
	}
	return nil
}

func isScheduleDate(text string) bool {
	parsed, err := time.Parse("2006-01-02", text)
	return err == nil && parsed.Format("2006-01-02") == text
}

func checkedScheduleStep(step scheduleStep, repeat string) (scheduleStep, error) {
	valid := false
	if repeat == repeatOnce {
		valid = len(step.At) == len(scheduleOnceLayout) && step.At[10] == 'T' && isScheduleDate(step.At[:10]) &&
			scheduleClock.MatchString(step.At[11:])
		step.Day, step.Time = nil, ""
	} else {
		step.At = ""
		if step.Day == nil {
			step.Day = new(int)
		}
		day := *step.Day
		valid = scheduleClock.MatchString(step.Time)
		if repeat == repeatWeekly {
			valid = valid && day >= 0 && day <= 6
		} else {
			valid = valid && ((day >= 1 && day <= 31) || (day >= scheduleEarliestDayOfEnd && day <= -1))
		}
	}
	if !valid {
		return step, scheduleError("invalid_step")
	}
	return step, nil
}

func sameScheduleStep(a, b scheduleStep) bool {
	return a.At == b.At && a.Time == b.Time && equalPtr(a.Day, b.Day) && equalPtr(a.Amount, b.Amount)
}

func equalPtr[T comparable](a, b *T) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// buildSchedule validates what the user entered. Steps of a one-time plan must
// lie ahead, except those an existing plan already has.
func buildSchedule(input scheduleInput, now time.Time, existing *budgetSchedule) (*scheduleDefinition, error) {
	zone, err := scheduleZone(input.Timezone)
	if err != nil {
		return nil, err
	}
	if len(input.Steps) < 1 || len(input.Steps) > scheduleMaxSteps {
		return nil, scheduleError("invalid_step")
	}
	once := input.Repeat == repeatOnce
	d := input.scheduleDefinition
	d.Note = strings.TrimSpace(d.Note)
	d.Steps = slices.Clone(input.Steps)
	if once && input.StartNow {
		d.Steps[0].At = now.In(zone).Format(scheduleOnceLayout)
	}
	for i := range d.Steps {
		if d.Steps[i], err = checkedScheduleStep(d.Steps[i], d.Repeat); err != nil {
			return nil, err
		}
	}
	if d.Steps[0].Amount == nil {
		return nil, scheduleError("restore_first")
	}
	if once {
		d.Until = ""
	}
	if d.Until != "" && !isScheduleDate(d.Until) {
		return nil, scheduleError("invalid_until")
	}
	if err := d.checkTimes(now); err != nil {
		return nil, err
	}
	if once && !input.StartNow {
		for cycle := range d.cycles(now) {
			for _, o := range cycle {
				known := existing != nil && existing.Timezone == d.Timezone &&
					slices.ContainsFunc(existing.Steps, func(s scheduleStep) bool { return sameScheduleStep(s, d.Steps[o.step]) })
				if !o.at.After(now) && !known {
					return nil, scheduleError("step_in_past")
				}
			}
		}
	}
	return &d, nil
}

// following is what runs first. A cycle that already changed the budget goes on with its remaining steps.
func (d *scheduleDefinition) following(now time.Time, startNow bool, existing *budgetSchedule) (*scheduleNext, error) {
	var first *occurrence
	if existing == nil || existing.Original == nil || startNow {
		first = d.firstRun(now, startNow)
	}
	if first == nil && existing != nil {
		first = d.firstAfter(now)
	}
	if first == nil {
		return nil, scheduleError("nothing_to_run")
	}
	return first.next(), nil
}

func (d *scheduleDefinition) upcoming(next *scheduleNext) []jx.M {
	out := []jx.M{}
	if next == nil {
		return out
	}
	add := func(o occurrence) {
		out = append(out, jx.M{"at": jx.ISO(o.at), "step": o.step, "amount": d.Steps[o.step].Amount})
	}
	first := next.occurrence()
	add(first)
	for o := range d.after(first.at) {
		if len(out) == scheduleUpcomingCount {
			break
		}
		add(o)
	}
	return out
}

func previewSchedule(input scheduleInput, existing *budgetSchedule) ([]jx.M, error) {
	now := scheduleNow()
	definition, err := buildSchedule(input, now, existing)
	if err != nil {
		return nil, err
	}
	next, err := definition.following(now, input.StartNow, existing)
	if err != nil {
		return nil, err
	}
	return definition.upcoming(next), nil
}

// scheduleView is a plan as the API returns it, newest history first.
type scheduleView struct {
	budgetSchedule
	Upcoming []jx.M `json:"upcoming"`
	CanEdit  *bool  `json:"can_edit,omitempty"`
}

func (p *budgetSchedule) view(canEdit *bool) scheduleView {
	view := scheduleView{budgetSchedule: *p, Upcoming: p.upcoming(p.Next), CanEdit: canEdit}
	view.History = slices.Clone(p.History)
	slices.Reverse(view.History)
	return view
}

// ---------------------------------------------------------------------------
// Changing plans
// ---------------------------------------------------------------------------

func auditSchedule(action, actor string, plan *budgetSchedule, details jx.M) {
	entry := jx.M{"schedule_id": plan.ID, "enterprise": plan.Enterprise}
	if plan.Target.Type == scheduleTargetUser {
		entry["login"] = plan.Target.Login
	} else {
		entry["scope"], entry["entity_name"], entry["budget_id"] = plan.Target.Scope, plan.Target.Name, plan.Target.BudgetID
	}
	for key, value := range details {
		if value != nil {
			entry[key] = value
		}
	}
	AuditRecord(action, actor, entry)
}

func (p *budgetSchedule) summary() jx.M {
	details := jx.M{"repeat": p.Repeat, "steps": jx.Normalize(p.Steps), "timezone": p.Timezone}
	if p.Until != "" {
		details["until"] = p.Until
	}
	return details
}

func createSchedule(input scheduleInput, enterprise string, target scheduleTarget, authority scheduleAuthority, actor string) (*budgetSchedule, error) {
	now := scheduleNow()
	definition, err := buildSchedule(input, now, nil)
	if err != nil {
		return nil, err
	}
	next, err := definition.following(now, input.StartNow, nil)
	if err != nil {
		return nil, err
	}
	plan := &budgetSchedule{
		ID: brNewID(), Enterprise: enterprise, Target: target, scheduleDefinition: *definition,
		Authority: authority, Status: scheduleActive, Next: next, History: []scheduleRun{},
		CreatedBy: actor, CreatedAt: jx.ISO(now), UpdatedBy: actor, UpdatedAt: jx.ISO(now),
	}
	schedulesRunning.Lock()
	err = updateSchedules(func(schedules *[]*budgetSchedule) error {
		for _, other := range *schedules {
			if other.Status != scheduleCompleted && other.targetKey() == plan.targetKey() {
				return scheduleError(scheduleAlreadyExistsCode)
			}
		}
		*schedules = append(*schedules, plan)
		return nil
	})
	schedulesRunning.Unlock()
	if err != nil {
		return nil, err
	}
	auditSchedule("budget_schedule_created", actor, plan, plan.summary())
	return plan, nil
}

func changeSchedule(id, actor string, change func(plan *budgetSchedule, now time.Time) error) (*budgetSchedule, error) {
	schedulesRunning.Lock()
	defer schedulesRunning.Unlock()
	return updateSchedulePlan(id, func(plan *budgetSchedule) error {
		if plan.Status == scheduleCompleted {
			return scheduleError(scheduleCompletedCode)
		}
		now := scheduleNow()
		if err := change(plan, now); err != nil {
			return err
		}
		plan.UpdatedBy, plan.UpdatedAt = actor, jx.ISO(now)
		return nil
	})
}

func updateSchedule(id string, input scheduleInput, authority scheduleAuthority, actor string) (*budgetSchedule, error) {
	plan, err := changeSchedule(id, actor, func(plan *budgetSchedule, now time.Time) error {
		definition, err := buildSchedule(input, now, plan)
		if err != nil {
			return err
		}
		next, err := definition.following(now, input.StartNow, plan)
		if err != nil {
			return err
		}
		plan.scheduleDefinition, plan.Authority, plan.Next, plan.Retry = *definition, authority, next, nil
		return nil
	})
	if err != nil {
		return nil, err
	}
	auditSchedule("budget_schedule_updated", actor, plan, plan.summary())
	return plan, nil
}

// setSchedulePaused: a resumed plan catches up, the step that should apply by then runs right away.
func setSchedulePaused(id string, paused bool, actor string) (*budgetSchedule, error) {
	plan, err := changeSchedule(id, actor, func(plan *budgetSchedule, _ time.Time) error {
		plan.Status = scheduleActive
		if paused {
			plan.Status = schedulePaused
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	action := "budget_schedule_resumed"
	if paused {
		action = "budget_schedule_paused"
	}
	auditSchedule(action, actor, plan, nil)
	return plan, nil
}

// deleteSchedule deletes a plan; with restore the budget first goes back to its amount before the plan.
func deleteSchedule(ctx context.Context, id string, restore bool, ops scheduleOps, actor string) error {
	schedulesRunning.Lock()
	defer schedulesRunning.Unlock()
	schedules, err := loadSchedules()
	if err != nil {
		return err
	}
	plan := findSchedule(schedules, id)
	if plan == nil {
		return scheduleError(scheduleNotFoundCode)
	}
	details := jx.M{}
	if restore && plan.Original != nil {
		current, err := ops.read(ctx, plan)
		if err != nil {
			return err
		}
		if !equalPtr(scheduleAmount(current), plan.Original.Amount) {
			if err := ops.write(ctx, plan, current, plan.Original.Amount); err != nil {
				return err
			}
		}
		if plan.Original.Amount != nil {
			details["restored_amount"] = *plan.Original.Amount
		}
	}
	if err := updateSchedules(func(schedules *[]*budgetSchedule) error {
		*schedules = slices.DeleteFunc(*schedules, func(p *budgetSchedule) bool { return p.ID == id })
		return nil
	}); err != nil {
		return err
	}
	auditSchedule("budget_schedule_deleted", actor, plan, details)
	return nil
}

// ---------------------------------------------------------------------------
// Running plans
// ---------------------------------------------------------------------------

func scheduleAmount(budget jx.M) *float64 {
	if budget == nil {
		return nil
	}
	amount := jx.Float(budget["budget_amount"])
	return &amount
}

// applyScheduleStep brings the budget to the step's amount and returns the outcome for the history.
func applyScheduleStep(ctx context.Context, plan *budgetSchedule, step scheduleStep, ops scheduleOps) (scheduleRun, error) {
	current, err := ops.read(ctx, plan)
	if err != nil {
		return scheduleRun{}, err
	}
	previous := scheduleAmount(current)
	amount := step.Amount
	if amount == nil {
		if plan.Original == nil {
			return scheduleRun{Status: "skipped", Error: scheduleNothingToRestore, PreviousAmount: previous}, nil
		}
		amount = plan.Original.Amount
	} else {
		if previous == nil || *amount > *previous {
			if err := ops.check(ctx, plan, *amount); err != nil {
				return scheduleRun{}, err
			}
		}
		if plan.Original == nil {
			// Saved before writing: after a crash in between, the changed amount must not count as the original.
			if _, err := updateSchedulePlan(plan.ID, func(stored *budgetSchedule) error {
				stored.Original = &scheduleOriginal{Amount: previous}
				return nil
			}); err != nil {
				return scheduleRun{}, err
			}
		}
	}
	if !equalPtr(amount, previous) {
		if err := ops.write(ctx, plan, current, amount); err != nil {
			return scheduleRun{}, err
		}
	}
	return scheduleRun{Status: "applied", Amount: amount, PreviousAmount: previous}, nil
}

func runSchedule(ctx context.Context, plan *budgetSchedule, ops scheduleOps, now time.Time) error {
	due := []occurrence{plan.Next.occurrence()}
	for o := range plan.after(due[0].at) {
		if o.at.After(now) {
			break
		}
		due = append(due, o)
	}
	last := due[len(due)-1]
	attempts := 0
	outcome, err := applyScheduleStep(ctx, plan, plan.Steps[last.step], ops)
	var blocked scheduleBlocked
	if errors.As(err, &blocked) {
		outcome = scheduleRun{Status: "blocked", Error: blocked.Error()}
	} else if err != nil {
		Logger.Warn(fmt.Sprintf("[budget-schedule] %s failed: %v", plan.ID, err))
		attempts = 1
		if len(due) == 1 && plan.Retry != nil {
			attempts += plan.Retry.Attempts
		}
		outcome = scheduleRun{Status: "failed", Error: err.Error()}
	}
	entry := func(o occurrence, run scheduleRun) scheduleRun {
		run.At, run.ScheduledFor, run.Step = jx.ISO(now), jx.ISO(o.at), o.step
		return run
	}
	if _, err := updateSchedulePlan(plan.ID, func(stored *budgetSchedule) error {
		for position, replaced := range due[:len(due)-1] {
			run := scheduleRun{Status: "missed"}
			if position == 0 && stored.Retry != nil {
				run = scheduleRun{Status: "failed", Error: stored.Retry.Error}
			}
			stored.History = append(stored.History, entry(replaced, run))
		}
		stored.Retry = nil
		if attempts > 0 {
			wait := scheduleRetry[min(attempts, len(scheduleRetry))-1]
			stored.Next = last.next()
			stored.Retry = &scheduleAttempt{Attempts: attempts, At: jx.ISO(now.Add(wait)), Error: outcome.Error}
		} else {
			stored.History = append(stored.History, entry(last, outcome))
			if plan.Steps[last.step].Amount == nil || last.step == len(plan.Steps)-1 {
				stored.Original = nil
			}
			if stored.Next = plan.firstAfter(last.at).next(); stored.Next == nil {
				stored.Status = scheduleCompleted
			}
		}
		if extra := len(stored.History) - scheduleMaxHistory; extra > 0 {
			stored.History = stored.History[extra:]
		}
		return nil
	}); err != nil {
		return err
	}
	if attempts <= 1 {
		details := jx.M{"result": outcome.Status, "success": outcome.Status == "applied" || outcome.Status == "skipped"}
		if outcome.Amount != nil {
			details["amount"] = *outcome.Amount
		}
		if outcome.PreviousAmount != nil {
			details["previous_amount"] = *outcome.PreviousAmount
		}
		if outcome.Error != "" {
			details["error"] = outcome.Error
		}
		auditSchedule("budget_schedule_run", plan.UpdatedBy, plan, details)
	}
	return nil
}

// dueAt: a failed step waits for its next attempt, but not beyond the step after it.
func (p *budgetSchedule) dueAt() time.Time {
	next := p.Next.occurrence().at
	if p.Retry == nil {
		return next
	}
	attempt, _ := jx.ParseISO(p.Retry.At)
	if replacement := p.firstAfter(next); replacement != nil && replacement.at.Before(attempt) {
		return replacement.at
	}
	return attempt
}

// runDueSchedules runs every step that is due, unless another process on this data directory is doing so.
func runDueSchedules(ctx context.Context, ops scheduleOps) error {
	if !jx.Exists(schedulesFile()) {
		return nil
	}
	schedulesRunning.Lock()
	defer schedulesRunning.Unlock()
	lock, err := os.OpenFile(dataPath("budget_schedules_run.lock"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer lock.Close()
	if syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		return nil
	}
	schedules, err := loadSchedules()
	if err != nil {
		return err
	}
	now := scheduleNow()
	for _, plan := range schedules {
		if plan.Status == scheduleActive && !plan.dueAt().After(now) {
			if err := runSchedule(ctx, plan, ops, now); err != nil {
				return err
			}
		}
	}
	return nil
}

// runSchedulesForever checks for due steps, including those that fell due while the server was down.
func runSchedulesForever(ops scheduleOps) {
	check := func() {
		defer func() {
			if rec := recover(); rec != nil {
				Logger.Error(fmt.Sprintf("[budget-schedule] panic: %v", rec))
			}
		}()
		if err := runDueSchedules(context.Background(), ops); err != nil {
			Logger.Error(fmt.Sprintf("[budget-schedule] Run failed: %v", err))
		}
	}
	for {
		check()
		time.Sleep(scheduleCheckEvery)
	}
}
