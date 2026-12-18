const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter, Routes, Route, Outlet } = require("react-router-dom");

test("report query page and report navigation retain the selected range", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, appType: "custom" });
  try {
    const { ReportQueryPage, queryPeriodText, savedTimeText, sortReportRows } = await server.ssrLoadModule("/pages/workspace/ReportQueryPage.tsx");
    const { reportPath, reportRangeFromSearch } = await server.ssrLoadModule("/pages/workspace/reportNavigation.ts");
    const layout = () => React.createElement(Outlet, { context: { shellState: { activeBooksetId: 1, hasOpenedBookset: true } } });
    const html = renderToStaticMarkup(React.createElement(MemoryRouter, null,
      React.createElement(Routes, null, React.createElement(Route, { element: React.createElement(layout) },
        React.createElement(Route, { path: "/", element: React.createElement(ReportQueryPage) })))));
    assert.match(html, /报表查询/);
    assert.match(html, /起始期间/);
    assert.match(html, /结束期间/);
    assert.match(html, /已入库/);
    const range = { from: { year: 2026, periodNo: 1 }, to: { year: 2026, periodNo: 3 } };
    const path = reportPath({ kind: "income", range });
    assert.equal(path, "/app/reports/income?from=2026%3A1&to=2026%3A3");
    assert.deepEqual(reportRangeFromSearch(path.slice(path.indexOf("?")), [range.from, range.to]), range);
    assert.equal(queryPeriodText(range), "2026年01期 - 2026年03期");
    assert.equal(queryPeriodText({ from: range.to, to: range.to }), "2026年03期 - 2026年03期");
    assert.equal(savedTimeText(null), "—");
    assert.equal(savedTimeText("invalid"), "时间无效");
    const periods = [{ year: 2026, periodNo: 1, startDate: "2026-03-01" },
      { year: 2026, periodNo: 3, startDate: "2026-01-01" }];
    const rows = [
      { number: "a", range: { from: range.from, to: range.from }, savedAt: "2026-01-01T00:00:00.000Z" },
      { number: "b", range: { from: range.to, to: range.to }, savedAt: "2026-02-01T00:00:00.000Z" },
      { number: "c", range: { from: range.to, to: range.to }, savedAt: null }
    ];
    assert.deepEqual(sortReportRows(rows, periods, "period", true).map((row) => row.number), ["b", "c", "a"]);
    assert.deepEqual(sortReportRows(rows, periods, "savedAt", false).map((row) => row.number), ["b", "a", "c"]);
    assert.deepEqual(sortReportRows(rows, periods, "savedAt", true).map((row) => row.number), ["a", "b", "c"]);
    assert.equal(reportRangeFromSearch("?from=2026%3A3&to=2026%3A1", [range.from, range.to]), null);
    assert.equal(reportRangeFromSearch("?from=2026%3A1&to=2027%3A1", [range.from, range.to]), null);
  } finally { await server.close(); }
});
