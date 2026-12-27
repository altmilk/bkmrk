/** A page Readability finds an article in. */
export const ARTICLE = (body: string, style = "") => `<!doctype html><html lang="en"><head><title>Field notes</title><style>${style}</style></head><body>
<nav><a href="#">Home</a></nav>
<article>
<h1>Field notes</h1>
<p>The quokka is a small macropod about the size of a domestic cat. It lives on Rottnest Island and a few scattered patches of the mainland, where it shelters in dense scrub during the heat of the day and comes out to feed at dusk.</p>
${body}
<p>Like other marsupials it raises a single joey in a pouch. Researchers now count the population every few years and track how fires and drought change it, which has made the island a long study site.</p>
</article></body></html>`;

/** A page without an article, which the reader's fallback reads. */
export const SHOWN = (body: string, style = "") => `<!doctype html><html lang="en"><head><title>Kettle notes</title><style>${style}</style></head><body><nav><a href="#">Home</a> <a href="#">Docs</a> <a href="#">Blog</a></nav><main><p>Why does the kettle ring twice?</p>${body}<p>Each call starts a timer.</p></main></body></html>`;

export const CODE_CASES: Record<string, { markup: string; style?: string; code: string[] }> = {
  "a pre and code block with blank lines and indentation": {
    markup: "<p>Install the kettle client, then start it:</p><pre><code>import kettle\n\ndef ring(times):\n    for _ in range(times):\n        kettle.ring()\n</code></pre><p>Call <code>ring(2)</code> to ring twice.</p>",
    code: ["import kettle\n\ndef ring(times):\n    for _ in range(times):\n        kettle.ring()"],
  },
  "a span per token": {
    markup: '<pre><code class="hljs language-python"><span class="hljs-keyword">def</span> <span class="hljs-title">brew</span>(cups):\n    <span class="hljs-keyword">return</span> cups * <span class="hljs-number">2</span>\n</code></pre>',
    code: ["def brew(cups):\n    return cups * 2"],
  },
  "line numbers in spans the page keeps out of a selection": {
    markup: '<pre><code><span class="ln">1</span>steep = 4\n<span class="ln">2</span>if steep:\n<span class="ln">3</span>    pour()\n</code></pre>',
    style: ".ln { user-select: none; margin-right: 1em; color: gray; }",
    code: ["steep = 4\nif steep:\n    pour()"],
  },
  "line numbers in ::before": {
    markup: '<pre><code><span class="line" data-n="1">steep = 4</span>\n<span class="line" data-n="2">if steep:</span>\n<span class="line" data-n="3">    pour()</span></code></pre>',
    style: ".line::before { content: attr(data-n); margin-right: 1em; }",
    code: ["steep = 4\nif steep:\n    pour()"],
  },
  "a table with a column of line numbers": {
    markup: '<div class="highlight"><table class="highlighttable"><tr><td class="linenos"><div class="linenodiv"><pre>1\n2\n3</pre></div></td><td class="code"><div class="highlight"><pre><span></span>steep = 4\nif steep:\n    pour()\n</pre></div></td></tr></table></div>',
    code: ["steep = 4\nif steep:\n    pour()"],
  },
  "a table of rows, each a line number and a line of code": {
    markup:
      '<table class="highlight"><tr><td class="blob-num" data-line-number="1"></td><td class="blob-code">steep = 4</td></tr><tr><td class="blob-num" data-line-number="2"></td><td class="blob-code">if steep:</td></tr><tr><td class="blob-num" data-line-number="3"></td><td class="blob-code">    pour()</td></tr><tr><td class="blob-num" data-line-number="4"></td><td class="blob-code"></td></tr><tr><td class="blob-num" data-line-number="5"></td><td class="blob-code">done()</td></tr></table>',
    style: ".blob-code { white-space: pre; font-family: monospace; } .blob-num::before { content: attr(data-line-number); }",
    code: ["steep = 4\nif steep:\n    pour()\n\ndone()"],
  },
  "copy controls inside the block": {
    markup: '<div class="code-box"><button type="button" class="copy">Copy</button><pre><span class="copy-label" data-clipboard-target="#brew">Copy code</span><code id="brew">brew --cups 2\n  --hot</code></pre></div>',
    code: ["brew --cups 2\n  --hot"],
  },
  "inline code, one styled to keep spaces": {
    markup: '<p>Call <code>ring(2)</code> or <code class="kept">ring( 3 )</code> to ring.</p>',
    style: ".kept { white-space: break-spaces; }",
    code: [],
  },
  "tabs and spaces": {
    markup: "<pre>func main() {\n\tif ok {\n\t\tbrew()  // two\n\t}\n    tea := 1\n}\n</pre>",
    code: ["func main() {\n\tif ok {\n\t\tbrew()  // two\n\t}\n    tea := 1\n}"],
  },
  "blank lines inside a block": {
    markup: "<pre>a = 1\n\n\nb = 2\n   \nc = 3</pre>",
    code: ["a = 1\n\n\nb = 2\n\nc = 3"],
  },
  "a very long line": {
    markup: `<pre>tea = "${"leaf ".repeat(80).trim()}"</pre>`,
    code: [`tea = "${"leaf ".repeat(80).trim()}"`],
  },
  "blocks inside a list and a block quote": {
    markup: "<ol><li>Fill the kettle:<pre>fill(1.5)\n  .boil()</pre></li><li>Pour.</li></ol><blockquote><p>The docs say:</p><pre>  steep(4)</pre></blockquote>",
    code: ["fill(1.5)\n  .boil()", "  steep(4)"],
  },
  "a code element laid out as a block": {
    markup: '<div class="sample"><code class="block">  x = 1\n\n  y = 2</code></div>',
    style: ".block { display: block; white-space: pre; }",
    code: ["  x = 1\n\n  y = 2"],
  },
};
