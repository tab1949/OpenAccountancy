const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter, Routes, Route, Outlet } = require("react-router-dom");

test("profit and cash flow pages start with empty tables and period selectors", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { FlowStatementPage } = await server.ssrLoadModule("/pages/workspace/FlowStatementPage.tsx");
    const layout = () => React.createElement(Outlet, { context: { shellState: { activeBooksetLabel: "测试", hasOpenedBookset: true } } });
    for (const [kind, title] of [["income", "利润表"], ["cashflow", "现金流量表"]]) {
      const html = renderToStaticMarkup(React.createElement(MemoryRouter, null,
        React.createElement(Routes, null, React.createElement(Route, { element: React.createElement(layout) },
          React.createElement(Route, { path: "/", element: React.createElement(FlowStatementPage, { kind }) })))));
      assert.match(html, new RegExp(`<h2>${title}</h2>`));
      assert.match(html, /<th>行次<\/th><th>项目<\/th><th>本期金额<\/th><th>上期金额<\/th>/);
      assert.match(html, /起始期间/);
      assert.match(html, /结束期间/);
      assert.doesNotMatch(html, />填列表格<\/button>|>编辑<\/button>|>入库<\/button>|<input/);
      if (kind === "cashflow") assert.match(html, /<tr><td class="table-number">4<\/td><td class="statement-calculated">经营活动现金流入小计<\/td><td class="table-number statement-calculated"><\/td><td class="table-number statement-calculated"><\/td><\/tr>/);
      else assert.match(html, /<tr><td class="table-number"><\/td><td class="statement-calculated">二、营业利润[^<]*<\/td><td class="table-number statement-calculated"><\/td><td class="table-number statement-calculated"><\/td><\/tr>/);
      if (kind === "income") {
        assert.match(html, /<tr><td class="table-number"><\/td><td>一、营业收入<\/td>/);
        assert.match(html, /<tr><td class="table-number">1<\/td><td>减：营业成本<\/td><td class="table-number"><\/td>/);
      }
    }
  } finally { await server.close(); }
});
