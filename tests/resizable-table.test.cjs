const test = require("node:test");
const assert = require("node:assert/strict");

test("grouped headers map resize edges to their actual columns", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const { headerColumns, resizedColumnWidth } = await server.ssrLoadModule("/components/ResizableTable.tsx");
    const cell = (colSpan = 1, rowSpan = 1) => ({ colSpan, rowSpan });
    const first = cell(1, 2), group = cell(2), left = cell(), right = cell();
    const columns = headerColumns({ tHead: { rows: [{ cells: [first, group] }, { cells: [left, right] }] } });
    assert.deepEqual([columns.get(first), columns.get(group), columns.get(left), columns.get(right)], [0, 2, 1, 2]);

    assert.equal(resizedColumnWidth(100, 150, 500, 200, 500), 300);
    assert.equal(resizedColumnWidth(100, 150, 500, 200, -500), 100);
    assert.equal(resizedColumnWidth(100, 300, 250, 100, -20), 280);
    assert.equal(resizedColumnWidth(100, 300, 250, 100, 20), 300);
  } finally {
    await server.close();
  }
});
