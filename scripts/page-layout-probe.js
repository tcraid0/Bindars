// Runs in WebKit against the open editor, from CI and release verification.
// A page shown as a card must keep its text exactly where a flush page puts it:
// with room to spare, and when the page is narrower than its text column.
(() => {
  const failures = [];
  let checks = 0;
  const check = (ok, message) => { checks++; if (!ok) failures.push(message); };
  const row = document.querySelector('[data-side-panels]');
  const page = row?.querySelector(':scope > .reader-column');
  const text = page?.querySelector('.cm-content');
  if (!text) return JSON.stringify({ checks, failures: ['page layout: no open document to measure'] });
  const original = { panels: row.getAttribute('data-side-panels'), width: row.style.width };
  const place = panels => {
    row.setAttribute('data-side-panels', panels);
    const { left, width } = text.getBoundingClientRect();
    return [left, width];
  };
  try {
    for (const [name, width] of [['roomy', ''], ['narrow', '480px']]) {
      row.style.width = width;
      const flush = place('hidden');
      const card = place('shown');
      check(getComputedStyle(page).marginBottom !== '0px', `page layout: the ${name} page did not become a card`);
      check(card.every((value, i) => Math.abs(value - flush[i]) < 0.5),
        `page layout: ${name} text at x ${flush[0]}, width ${flush[1]} on a flush page; x ${card[0]}, width ${card[1]} on a card`);
    }
  } finally {
    row.style.width = original.width;
    row.setAttribute('data-side-panels', original.panels);
  }
  return JSON.stringify({ checks, failures });
})()
