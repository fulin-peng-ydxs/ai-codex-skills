// Render the guide's common Markdown syntax without interpreting embedded HTML.
const escape = (value) => value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

function inline(text) {
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^\s)]+)\)/g;
  let html = '', offset = 0;
  for (const match of text.matchAll(pattern)) {
    html += escape(text.slice(offset, match.index));
    if (match[1]) html += `<code>${escape(match[1])}</code>`;
    else if (match[2]) html += `<strong>${escape(match[2])}</strong>`;
    else {
      const [, , , label, href] = match;
      // Repository references remain readable; only web links navigate away.
      html += /^https?:\/\//i.test(href)
        ? `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>`
        : `<span>${escape(label)} <code>${escape(href)}</code></span>`;
    }
    offset = match.index + match[0].length;
  }
  return html + escape(text.slice(offset));
}

export function renderMarkdown(content) {
  const blocks = [], paragraph = [];
  let list = '', code = null;
  const flushParagraph = () => {
    if (paragraph.length) blocks.push(`<p>${inline(paragraph.splice(0).join('\n'))}</p>`);
  };
  const closeList = () => { if (list) blocks.push(`</${list}>`); list = ''; };
  for (const line of content.replace(/\r\n?/g, '\n').split('\n')) {
    if (/^\s*```/.test(line)) {
      flushParagraph(); closeList();
      if (code === null) code = [];
      else { blocks.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`); code = null; }
      continue;
    }
    if (code !== null) { code.push(line); continue; }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    const item = /^\s*(?:([-+*])|\d+[.)])\s+(.+)$/.exec(line);
    if (heading) {
      flushParagraph(); closeList();
      blocks.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
    } else if (item) {
      flushParagraph();
      const type = item[1] ? 'ul' : 'ol';
      if (type !== list) { closeList(); list = type; blocks.push(`<${type}>`); }
      blocks.push(`<li>${inline(item[2])}</li>`);
    } else {
      closeList();
      if (!line.trim()) flushParagraph();
      else paragraph.push(line);
    }
  }
  flushParagraph(); closeList();
  if (code !== null) blocks.push(`<pre><code>${escape(code.join('\n'))}</code></pre>`);
  return blocks.join('\n');
}
