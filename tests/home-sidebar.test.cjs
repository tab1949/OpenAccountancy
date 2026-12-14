const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const { MemoryRouter } = require("react-router-dom");

test("home initially hides the secondary sidebar without hiding primary navigation", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    await server.ssrLoadModule("/i18n/index.ts");
    const { ShellLayout } = await server.ssrLoadModule("/App.tsx");
    const { CurrentAccountingPeriodContext } = await server.ssrLoadModule("/CurrentAccountingPeriodContext.ts");
    const render = (path, hasOpenedBookset) => renderToStaticMarkup(
      React.createElement(CurrentAccountingPeriodContext.Provider, { value: { currentAccountingPeriod: null } },
        React.createElement(MemoryRouter, { initialEntries: [path] },
          React.createElement(ShellLayout, {
            shellState: { appName: "OpenAccountancy", version: "1", hasOpenedBookset, activeBooksetId: hasOpenedBookset ? 1 : null, activeBooksetLabel: "", todoItems: [] },
            recentBooksets: [],
            refreshShellData: async () => {},
            authSession: { role: "admin", permissions: [], displayName: "", userName: "" },
            onLogout: async () => {},
            onOpenBooksetOperation: () => {}
          })
        )
      )
    );

    for (const opened of [false, true]) {
      const home = render("/app/home", opened);
      assert.match(home, /workspace-secondary-hidden/);
      assert.match(home, /sidebar-primary/);
      assert.doesNotMatch(home, /class="sidebar-secondary"/);
      assert.doesNotMatch(home, /primary-nav-item-active/);
    }

    const module = render("/app/voucher/fill", true);
    assert.match(module, /class="sidebar-secondary"/);
    assert.match(module, /primary-nav-item-active/);
    assert.doesNotMatch(module, /workspace-secondary-hidden/);
    assert.match(module, /每张凭证固定 11 行/);
    assert.doesNotMatch(render("/app/voucher/fill", false), /每张凭证固定 11 行/);
    assert.doesNotMatch(render("/app/voucher/query", true), /每张凭证固定 11 行/);
  } finally {
    await server.close();
  }
});
