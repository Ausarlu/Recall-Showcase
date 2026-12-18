/** Page a filtered list; totals always describe the full matching set. */
export function paginate<T>(
  items: T[],
  requestedPage: number,
  pageSize: number,
) {
  const size = [20, 50, 100].includes(pageSize) ? pageSize : 50;
  const pages = Math.max(1, Math.ceil(items.length / size));
  const page = Math.max(1, Math.min(pages, Math.trunc(requestedPage) || 1));
  const start = (page - 1) * size;
  return {
    items: items.slice(start, start + size),
    page,
    pages,
    total: items.length,
    first: items.length ? start + 1 : 0,
    last: Math.min(start + size, items.length),
  };
}
