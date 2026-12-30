package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/satomic/octofinance/backend-go/internal/jx"
)

func setScheduleNow(t *testing.T, text string) {
	t.Helper()
	at, ok := jx.ParseISO(text)
	if !ok {
		t.Fatalf("bad time %q", text)
	}
	scheduleNow = func() time.Time { return at.UTC() }
}

func scheduleTestSetup(t *testing.T) {
	prevDir, prevNow := DataDir, scheduleNow
	DataDir = t.TempDir()
	t.Cleanup(func() { DataDir, scheduleNow = prevDir, prevNow })
	setScheduleNow(t, "2026-12-30T08:24:00")
}

func scheduleFromJSON(t *testing.T, text string) scheduleInput {
	t.Helper()
	input := scheduleInput{scheduleDefinition: scheduleDefinition{Timezone: "UTC"}}
	if err := json.Unmarshal([]byte(text), &input); err != nil {
		t.Fatal(err)
	}
	return input
}

const monthEndPlan = `"repeat":"monthly","steps":[{"day":-5,"time":"00:00","amount":200},{"day":1,"time":"00:00","amount":null}]`

func TestScheduleTimes(t *testing.T) {
	scheduleTestSetup(t)
	for name, tc := range map[string]struct{ plan, want string }{
		"month end":        {`{` + monthEndPlan + `}`, "2027-01-27T00:00 2027-02-01T00:00 2027-02-24T00:00 2027-03-01T00:00"},
		"start now":        {`{` + monthEndPlan + `,"start_now":true}`, "2026-12-27T00:00 2027-01-01T00:00 2027-01-27T00:00 2027-02-01T00:00"},
		"end date":         {`{` + monthEndPlan + `,"until":"2027-01-31"}`, "2027-01-27T00:00 2027-02-01T00:00"},
		"time zone":        {`{"repeat":"once","timezone":"Asia/Taipei","steps":[{"at":"2027-01-01T08:00","amount":5}]}`, "2027-01-01T00:00"},
		"short month, DST": {`{"repeat":"monthly","timezone":"America/New_York","steps":[{"day":31,"time":"12:00","amount":5}]}`, "2026-12-31T17:00 2027-01-31T17:00 2027-02-28T17:00 2027-03-31T16:00"},
		"weekly":           {`{"repeat":"weekly","steps":[{"day":4,"time":"18:00","amount":9},{"day":0,"time":"09:00","amount":null}]}`, "2027-01-01T18:00 2027-01-04T09:00 2027-01-08T18:00 2027-01-11T09:00"},
		"past":             {`{"repeat":"once","steps":[{"at":"2026-12-01T00:00","amount":5}]}`, "step_in_past"},
		"order":            {`{"repeat":"once","steps":[{"at":"2027-01-02T00:00","amount":5},{"at":"2027-01-01T00:00","amount":6}]}`, "steps_order"},
		"overlap":          {`{"repeat":"monthly","steps":[{"day":20,"time":"00:00","amount":5},{"day":10,"time":"00:00","amount":6},{"day":25,"time":"00:00","amount":7}]}`, "steps_overlap"},
		"no such day":      {`{"repeat":"once","steps":[{"at":"2027-02-30T00:00","amount":5}]}`, "invalid_step"},
		"restore first":    {`{"repeat":"once","steps":[{"at":"2027-01-02T00:00","amount":null}]}`, "restore_first"},
		"ended":            {`{` + monthEndPlan + `,"until":"2026-12-31"}`, "nothing_to_run"},
		"unknown zone":     {`{` + monthEndPlan + `,"timezone":"Mars/Base"}`, "invalid_timezone"},
	} {
		upcoming, err := previewSchedule(scheduleFromJSON(t, tc.plan), nil)
		got := []string{}
		for _, o := range upcoming[:min(4, len(upcoming))] {
			got = append(got, jx.Str(o["at"])[:16])
		}
		if err != nil {
			got = []string{err.Error()}
		}
		if strings.Join(got, " ") != tc.want {
			t.Errorf("%s: %v, want %s", name, got, tc.want)
		}
	}
}

// scheduleFake stands in for GitHub: one budget whose writes are recorded.
type scheduleFake struct {
	amount  *float64
	fail    error
	blocked error
	writes  []string
}

func (f *scheduleFake) ops() scheduleOps {
	return scheduleOps{
		read: func(context.Context, *budgetSchedule) (jx.M, error) {
			if f.amount == nil {
				return nil, nil
			}
			return jx.M{"id": "b", "budget_amount": *f.amount}, nil
		},
		check: func(context.Context, *budgetSchedule, float64) error { return f.blocked },
		write: func(_ context.Context, _ *budgetSchedule, _ jx.M, amount *float64) error {
			if f.fail != nil {
				return f.fail
			}
			f.amount = amount
			if amount == nil {
				f.writes = append(f.writes, "none")
			} else {
				f.writes = append(f.writes, jx.Str(*amount))
			}
			return nil
		},
	}
}

func TestScheduleRuns(t *testing.T) {
	hundred := 100.0
	twice := `{"repeat":"once","steps":[{"at":"2027-01-01T00:00","amount":200},{"at":"2027-01-05T00:00","amount":null}]}`
	for name, tc := range map[string]struct {
		plan    string
		start   *float64
		blocked error
		failAt  string
		runs    []string
		writes  string
		history string
		status  string
	}{
		"raised and put back": {plan: `{` + monthEndPlan + `,"start_now":true}`, start: &hundred,
			runs:   []string{"2026-12-30T08:25:00", "2026-12-31T00:00:00", "2027-01-01T00:00:05", "2027-01-27T00:00:00"},
			writes: "200 100 200", history: "applied applied applied", status: "active"},
		"created budget is removed": {plan: twice,
			runs: []string{"2027-01-01T00:00:00", "2027-01-05T00:00:00"}, writes: "200 none", history: "applied applied", status: "completed"},
		"missed while down": {plan: twice, start: &hundred,
			runs: []string{"2027-01-06T00:00:00"}, writes: "", history: "missed skipped", status: "completed"},
		"failure is retried": {plan: twice, start: &hundred, failAt: "2027-01-01T00:00:00",
			runs:   []string{"2027-01-01T00:00:00", "2027-01-01T00:00:30", "2027-01-01T00:01:00", "2027-01-05T00:00:00"},
			writes: "200 100", history: "applied applied", status: "completed"},
		"failure is replaced by the next step": {plan: twice, start: &hundred, failAt: "2027-01-01T00:00:00",
			runs:   []string{"2027-01-01T00:00:00", "2027-01-05T00:00:00"},
			writes: "", history: "failed applied", status: "completed"},
		"refused increase": {plan: twice, start: &hundred, blocked: scheduleBlocked("exceeds_budget_limit"),
			runs: []string{"2027-01-01T00:00:00", "2027-01-05T00:00:00"}, writes: "", history: "blocked skipped", status: "completed"},
	} {
		t.Run(name, func(t *testing.T) {
			scheduleTestSetup(t)
			fake := &scheduleFake{amount: tc.start, blocked: tc.blocked}
			target := scheduleTarget{Type: scheduleTargetUser, Login: "bob"}
			plan, err := createSchedule(scheduleFromJSON(t, tc.plan), "ent", target, scheduleAuthority{Admin: true}, "admin")
			if err != nil {
				t.Fatal(err)
			}
			if _, err := createSchedule(scheduleFromJSON(t, tc.plan), "ent", scheduleTarget{Type: scheduleTargetUser, Login: "Bob"}, scheduleAuthority{Admin: true}, "admin"); err != scheduleError(scheduleAlreadyExistsCode) {
				t.Errorf("second plan for the same budget: %v", err)
			}
			for _, at := range tc.runs {
				setScheduleNow(t, at)
				fake.fail = nil
				if at == tc.failAt {
					fake.fail = errors.New("budget_write_failed")
				}
				if err := runDueSchedules(context.Background(), fake.ops()); err != nil {
					t.Fatal(err)
				}
			}
			schedules, _ := loadSchedules()
			stored := findSchedule(schedules, plan.ID)
			history := []string{}
			for _, run := range stored.History {
				history = append(history, run.Status)
			}
			if got := strings.Join(fake.writes, " "); got != tc.writes {
				t.Errorf("writes = %q, want %q", got, tc.writes)
			}
			if got := strings.Join(history, " "); got != tc.history || stored.Status != tc.status {
				t.Errorf("history = %q (%s), want %q (%s)", got, stored.Status, tc.history, tc.status)
			}
		})
	}
}

func TestSchedulePausedPlanCanBeDeletedWithRestore(t *testing.T) {
	scheduleTestSetup(t)
	hundred := 100.0
	fake := &scheduleFake{amount: &hundred}
	input := scheduleFromJSON(t, `{"repeat":"once","start_now":true,"steps":[{"amount":200},{"at":"2027-01-01T00:00","amount":null}]}`)
	plan, err := createSchedule(input, "ent", scheduleTarget{Type: scheduleTargetUser, Login: "bob"}, scheduleAuthority{Admin: true}, "admin")
	if err != nil {
		t.Fatal(err)
	}
	run := func(at string) {
		setScheduleNow(t, at)
		if err := runDueSchedules(context.Background(), fake.ops()); err != nil {
			t.Fatal(err)
		}
	}
	run("2026-12-30T08:24:10")
	// The step that already ran may stay although it lies in the past.
	input = scheduleInput{scheduleDefinition: plan.scheduleDefinition}
	input.Steps = []scheduleStep{plan.Steps[0], {At: "2027-01-03T00:00"}}
	if _, err := updateSchedule(plan.ID, input, scheduleAuthority{Admin: true}, "admin"); err != nil {
		t.Fatal(err)
	}
	if _, err := setSchedulePaused(plan.ID, true, "admin"); err != nil {
		t.Fatal(err)
	}
	run("2027-01-04T00:00:00")
	if got := strings.Join(fake.writes, " "); got != "200" {
		t.Fatalf("writes while paused = %q", got)
	}
	if err := deleteSchedule(context.Background(), plan.ID, true, fake.ops(), "admin"); err != nil {
		t.Fatal(err)
	}
	if schedules, _ := loadSchedules(); len(schedules) != 0 || *fake.amount != 100 {
		t.Fatalf("after delete: %d plans, budget %v", len(schedules), *fake.amount)
	}
}
