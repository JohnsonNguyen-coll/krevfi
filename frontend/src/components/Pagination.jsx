export function pageCount(total, size) {
  return Math.max(1, Math.ceil(total / size));
}

export function Pagination({ page, size, total, setPage, label = 'Results' }) {
  const count = pageCount(total, size);
  if (count === 1) return null;
  return <div className="pagination" role="group" aria-label={label + ' pagination'}>
    <span aria-live="polite">{page * size + 1}–{Math.min(total, (page + 1) * size)} of {total}</span>
    <div className="pagination-controls">
      <button type="button" className="chip" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
      <button type="button" className="chip" disabled={page + 1 === count} onClick={() => setPage(page + 1)}>Next</button>
    </div>
  </div>;
}
