const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter, Routes, Route, Outlet } = require("react-router-dom");

test("bookkeeping defaults to the current fiscal period and validates inclusive month ranges", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const { BookkeepingPage, bookkeepingDateRange } = await server.ssrLoadModule("/pages/workspace/BookkeepingPage.tsx");
    const period = { date: "2024-02-05", startDate: "2024-01-20", endDate: "2024-02-19", year: 2024, periodNo: 1, status: "open" };
    assert.deepEqual(bookkeepingDateRange(period, false, "", ""), { dateFrom: "2024-01-20", dateTo: "2024-02-19" });
    assert.deepEqual(bookkeepingDateRange(period, true, "2024-01", "2024-02"), { dateFrom: "2024-01-01", dateTo: "2024-02-29" });
    assert.deepEqual(bookkeepingDateRange(period, true, "2023-12", "2024-01"), { dateFrom: "2023-12-01", dateTo: "2024-01-31" });
    assert.throws(() => bookkeepingDateRange(period, true, "2024-02", "2024-01"), /起始月份不能晚于/);
    assert.throws(() => bookkeepingDateRange(period, true, "", "2024-01"), /请选择完整/);
    assert.throws(() => bookkeepingDateRange(null, false, "", ""), /选择会计期间/);

    const layout = () => React.createElement(Outlet, { context: { shellState: { currentAccountingPeriod: period } } });
    const html = renderToStaticMarkup(React.createElement(MemoryRouter, null,
      React.createElement(Routes, null, React.createElement(Route, { element: React.createElement(layout) },
        React.createElement(Route, { path: "/", element: React.createElement(BookkeepingPage) })))));
    assert.match(html, /type="checkbox"\/>显示时间范围内的凭证/);
    assert.match(html, /aria-label="起始月份" disabled="" value="2024-02"/);
    assert.match(html, /aria-label="结束月份" disabled="" value="2024-02"/);
  } finally { await server.close(); }
});
