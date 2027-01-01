import { btn, icon } from './kit.js';

// Render one page of matching indices. Commands still refer to the original list.
export function pagedRows(indices, page, command, render, size = 80) {
  if (!indices.length) return '<div class="empty">' + icon('Search', 28) + '<p>Ничего не найдено</p></div>';
  const last = Math.floor((indices.length - 1) / size);
  const at = Math.max(0, Math.min(page, last));
  const start = at * size;
  const end = Math.min(start + size, indices.length);
  const rows = indices.slice(start, end).map(render).join('');
  if (!last) return rows;
  return (
    '<div class="library-nav">' +
    btn(command + ':' + Math.max(0, at - 1), 'ChevronLeft', 'Назад', '', 17, at ? '' : 'disabled') +
    '<span>' +
    (start + 1) +
    '–' +
    end +
    ' из ' +
    indices.length +
    '</span>' +
    btn(command + ':' + (at + 1), 'ChevronRight', 'Дальше', '', 17, at < last ? '' : 'disabled') +
    '</div>' +
    rows
  );
}
