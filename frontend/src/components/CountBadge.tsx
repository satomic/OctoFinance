/** Red circle with a number of open items; renders nothing for 0. */
export function CountBadge({ count, label }: { count: number; label: string }) {
  if (count <= 0) return null;
  return <span className="count-badge" role="status" aria-label={`${label}: ${count}`} title={`${label}: ${count}`}>{count > 99 ? "99+" : count}</span>;
}
