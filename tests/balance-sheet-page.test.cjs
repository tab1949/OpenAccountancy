const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter, Routes, Route, Outlet } = require("react-router-dom");

test("balance sheet initially shows an empty numbered table without edit controls", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { BalanceSheetPage } = await server.ssrLoadModule("/pages/workspace/BalanceSheetPage.tsx");
    const context = { shellState: { activeBooksetLabel: "测试", hasOpenedBookset: true } };
    const layout = () => React.createElement(Outlet, { context });
    const html = renderToStaticMarkup(React.createElement(MemoryRouter, { initialEntries: ["/"] },
      React.createElement(Routes, null, React.createElement(Route, { element: React.createElement(layout) },
        React.createElement(Route, { path: "/", element: React.createElement(BalanceSheetPage) })))));
    assert.match(html, /资产负债表/);
    assert.match(html, /表格编号：会企 01 表/);
    assert.doesNotMatch(html, /年初余额取上年末已入库报表；账套启用前余额为零。/);
    assert.match(html, /<th>行次<\/th><th>资产<\/th><th>期末余额<\/th><th>上年年末余额<\/th><th>行次<\/th><th>负债和所有者权益（或股东权益）<\/th>/);
    assert.match(html, /<td><\/td><td>流动资产：<\/td><td><\/td><td><\/td>/);
    assert.match(html, /<td class="table-number">1<\/td><td>货币资金<\/td><td class="table-number"><\/td><td class="table-number"><\/td><td class="table-number">\d+<\/td><td>短期借款<\/td>/);
    assert.doesNotMatch(html, />填列表格<\/button>|>编辑<\/button>|>入库<\/button>|<input/);
  } finally { await server.close(); }
});
