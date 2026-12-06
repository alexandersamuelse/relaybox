/** Fill {{ placeholders }} in a template. Unknown keys become empty strings. */
function render(template, vars) {
  return String(template || '').replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key) => {
    const v = vars[key] ?? vars[key.toLowerCase()];
    return v == null ? '' : String(v);
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function textToHtml(text) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1b1d21">${
    escapeHtml(text).replace(/\n/g, '<br>')}</div>`;
}

module.exports = { render, escapeHtml, textToHtml };
