const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter, Routes, Route, Outlet } = require("react-router-dom");

test("report query page and report navigation retain the selected range", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, appType: "custom" });
  try {
    const { ReportQueryPage, queryPeriodText, savedTimeText } = await server.ssrLoadModule("/pages/workspace/ReportQueryPage.tsx");
    const { reportPath, reportRangeFromSearch } = await server.ssrLoadModule("/pages/workspace/reportNavigation.ts");
    const layout = () => React.createElement(Outlet, { context: { shellState: { activeBooksetId: 1, hasOpenedBookset: true } } });
    const html = renderToStaticMarkup(React.createElement(MemoryRouter, null,
      React.createElement(Routes, null, React.createElement(Route, { element: React.createElement(layout) },
        React.createElement(Route, { path: "/", element: React.createElement(ReportQueryPage) })))));
    assert.match(html, /报表查询/);
    assert.match(html, /起始期间/);
    assert.match(html, /结束期间/);
    const range = { from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 3 } };
    const path = reportPath({ kind: "income", range });
    assert.equal(path, "/app/reports/income?from=2026%3A1&to=2026%3A3");
    assert.deepEqual(reportRangeFromSearch(path.slice(path.indexOf("?")), [range.from, range.to]), range);
    assert.equal(queryPeriodText(range), "2026年01期 - 2026年03期");
    assert.equal(queryPeriodText({ from: range.to, to: range.to }), "2026年03期 - 2026年03期");
    assert.equal(savedTimeText(null), "—");
    assert.equal(savedTimeText("invalid"), "时间无效");
    assert.equal(reportRangeFromSearch("?from=2026%3A3&to=2026%3A1", [range.from, range.to]), null);
    assert.equal(reportRangeFromSearch("?from=2026%3A1&to=2027%3A1", [range.from, range.to]), null);
  } finally { await server.close(); }
});
