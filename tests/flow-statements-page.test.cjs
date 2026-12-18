const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter, Routes, Route, Outlet } = require("react-router-dom");

for (const [kind, title] of [["income", "利润表"], ["cashflow", "现金流量表"]]) test(`${kind} page starts with empty table and period selectors`, async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { FlowStatementPage } = await server.ssrLoadModule("/pages/workspace/FlowStatementPage.tsx");
    const layout = () => React.createElement(Outlet, { context: { shellState: { activeBooksetLabel: "测试", hasOpenedBookset: true } } });
      const html = renderToStaticMarkup(React.createElement(MemoryRouter, null,
        React.createElement(Routes, null, React.createElement(Route, { element: React.createElement(layout) },
          React.createElement(Route, { path: "/", element: React.createElement(FlowStatementPage, { kind }) })))));
      assert.match(html, new RegExp(`<h2>${title}</h2>`));
      assert.match(html, /<th>行次<\/th><th>项目<\/th><th>本期金额<\/th><th>上期金额<\/th>/);
      assert.match(html, /起始期间/);
      assert.match(html, /结束期间/);
      assert.doesNotMatch(html, />填列表格<\/button>|>编辑<\/button>|>入库<\/button>|<input/);
      if (kind === "cashflow") {
        assert.match(html, /<td style="padding-left:23px">一、经营活动产生的现金流量：<\/td>/);
        assert.match(html, /<tr><td class="table-number">4<\/td><td class="statement-calculated" style="padding-left:39px">经营活动现金流入小计<\/td><td class="table-number statement-calculated"><\/td><td class="table-number statement-calculated"><\/td><\/tr>/);
      }
      else assert.match(html, /<tr><td class="table-number"><\/td><td class="statement-calculated">二、营业利润[^<]*<\/td><td class="table-number statement-calculated"><\/td><td class="table-number statement-calculated"><\/td><\/tr>/);
      if (kind === "income") {
        assert.match(html, /<tr><td class="table-number"><\/td><td>一、营业收入<\/td>/);
        assert.match(html, /<tr><td class="table-number">1<\/td><td style="padding-left:23px">减：营业成本<\/td><td class="table-number"><\/td>/);
        assert.match(html, /<td style="padding-left:39px">销售费用<\/td>/);
        assert.match(html, /<td style="padding-left:39px">其中：利息费用<\/td>/);
        assert.match(html, /<td style="padding-left:55px">利息收入<\/td>/);
        assert.match(html, /<td style="padding-left:23px">加：其他收益<\/td>/);
        assert.match(html, /<td class="statement-calculated" style="padding-left:23px">（一）不能重分类进损益的其他综合收益<\/td>/);
        assert.match(html, /<td style="padding-left:39px">1．重新计量设定受益计划变动额<\/td>/);
      }
  } finally { await server.close(); }
});
