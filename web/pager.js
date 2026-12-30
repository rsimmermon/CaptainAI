// Shared pagination controls for list views. The caller owns fetching and current state.
const CaptainPager = (() => {
  const pageSizes = [25, 50, 100, 300];

  function mount(container, { total, page, perPage, onPage, onPerPage }) {
    const pages = Math.max(1, Math.ceil(total / perPage));
    const current = Math.min(Math.max(1, page), pages);
    const start = total ? (current - 1) * perPage + 1 : 0;
    const end = Math.min(current * perPage, total);
    const numbers = new Set([1, pages]);
    for (let p = Math.max(1, current - 2); p <= Math.min(pages, current + 2); p++) numbers.add(p);
    let previous = 0;
    const buttons = [...numbers].sort((a, b) => a - b).map(p => {
      const gap = p > previous + 1 ? '<span class="pager-gap" aria-hidden="true">…</span>' : '';
      previous = p;
      return gap + '<button type="button" data-pager-page="' + p + '"' +
        (p === current ? ' class="active" aria-current="page"' : '') + ' aria-label="Page ' + p + '">' + p + '</button>';
    }).join('');
    container.innerHTML = '<span class="pager-count">Showing ' + start + ' to ' + end + ' of ' + total + ' records</span>' +
      '<div class="pager-pages" role="navigation" aria-label="Pages">' +
      '<button type="button" data-pager-page="' + (current - 1) + '" aria-label="Previous page"' +
      (current === 1 ? ' disabled' : '') + '>‹</button>' + buttons +
      '<button type="button" data-pager-page="' + (current + 1) + '" aria-label="Next page"' +
      (current === pages ? ' disabled' : '') + '>›</button></div>' +
      '<label class="pager-size">Per page <select aria-label="Records per page">' + pageSizes.map(size =>
        '<option value="' + size + '"' + (size === perPage ? ' selected' : '') + '>' + size + '</option>').join('') +
      '</select></label>';
    container.onclick = event => {
      const button = event.target.closest('[data-pager-page]');
      if (button && !button.disabled) onPage(Number(button.dataset.pagerPage));
    };
    container.onchange = event => {
      if (event.target.matches('.pager-size select')) onPerPage(Number(event.target.value));
    };
  }

  return { mount, pageSizes };
})();
