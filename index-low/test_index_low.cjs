const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const withoutInitialLoad = script.replace(/\n\s*loadData\(\);\s*$/, "");
assert.notEqual(withoutInitialLoad, script);

function fixture(symbol, quoteDate = "20261202100000") {
  const quote = Array(35).fill("");
  quote[3] = "99";
  quote[30] = quoteDate;
  quote[33] = "110";
  quote[34] = "90";
  return {
    code: 0,
    data: {
      [symbol]: {
        day: [
          ["2026-11-30", "101", "101", "105", "95", "1"],
          ["2026-12-01", "100", "100", "104", "94", "1"],
          ["2026-12-02", "102", "102", "108", "96", "1"]
        ],
        qt: { [symbol]: quote }
      }
    }
  };
}

function setup() {
  const elements = {};
  const requests = [];
  const delays = [];
  let fetchResponse = (symbol) => fixture(symbol);
  const document = {
    hidden: false,
    getElementById(id) {
      return elements[id] ||= { innerHTML: "", textContent: "", className: "", value: "", disabled: false, addEventListener() {} };
    },
    addEventListener() {}
  };
  const context = vm.createContext({
    document, URLSearchParams, AbortController, Intl,
    fetch: async (url, options) => {
      const parsed = new URL(url);
      const symbol = parsed.searchParams.get("param").split(",")[0];
      requests.push({ url: parsed, options });
      return { ok: true, json: async () => fetchResponse(symbol) };
    },
    setTimeout(callback, delay) {
      delays.push(delay);
      if (delay === 600 || delay === 1200) queueMicrotask(callback);
      return delays.length;
    },
    clearTimeout() {}
  });
  vm.runInContext(withoutInitialLoad, context);
  vm.runInContext('shanghaiNow = () => ({ date: "2026-12-02", minutes: 600, second: 0, weekday: "Wed" })', context);
  return {
    context, elements, requests, delays,
    setResponse(fn) { fetchResponse = fn; },
    run(code) { return vm.runInContext(code, context); }
  };
}

test("uses the four Tencent index symbols and the same three-day-low calculation", async () => {
  const app = setup();
  await app.run("loadData()");
  assert.deepEqual(app.requests.map(({ url }) => url.searchParams.get("param")), [
    "sh000001,day,,,110", "sz399001,day,,,110", "sz399006,day,,,110", "sh000680,day,,,110"
  ]);
  assert(app.requests.every(({ url, options }) => url.origin === "https://web.ifzq.gtimg.cn" && options.cache === "no-store"));
  assert.equal(app.run("state.selected"), "2026-12-02");
  assert.equal(app.run("state.rows.sh[2].close"), 99);
  assert.equal(app.run("state.rows.sh[2].low"), 90);
  assert.equal(app.run("lowStatus(state.rows.sh, 2).closeLow"), true);
  assert.equal(app.run("lowStatus(state.rows.sh, 2).lowestLow"), true);
  assert.equal((app.elements.cards.innerHTML.match(/<article /g) || []).length, 4);
  assert.equal(app.run("state.error"), "");
  assert.equal(app.delays.at(-1), 30000);
});

test("does not replace a daily candle with an old or invalid live quote", async () => {
  const app = setup();
  app.setResponse((symbol) => fixture(symbol, "20261201100000"));
  let rows = await app.run("fetchIndex(INDICES[0])");
  assert.equal(rows[2].close, 102);
  assert.equal(rows[2].low, 96);

  app.setResponse((symbol) => {
    const data = fixture(symbol);
    data.data[symbol].qt[symbol][30] = 20261202100000;
    return data;
  });
  rows = await app.run("fetchIndex(INDICES[0])");
  assert.equal(rows[2].close, 102);
});

test("keeps previous data and automatically retries after a failed refresh", async () => {
  const app = setup();
  await app.run("loadData()");
  const previousCards = app.elements.cards.innerHTML;
  const previousUpdated = app.run("state.updated.getTime()");
  app.setResponse(() => { throw new TypeError("Failed to fetch"); });
  await app.run("loadData()");
  assert.equal(app.run("state.selected"), "2026-12-02");
  assert.equal(app.run("state.updated.getTime()"), previousUpdated);
  assert.equal(app.elements.cards.innerHTML, previousCards);
  assert.match(app.run("state.error"), /网络连接失败/);
  assert.match(app.elements["refresh-status"].innerHTML, /1 分钟后自动重试/);
  assert.equal(app.delays.at(-1), 60000);
  assert.equal(app.elements["refresh-btn"].disabled, false);
});

test("keeps refreshing during trading when today's candle has not arrived", async () => {
  const app = setup();
  app.setResponse((symbol) => {
    const data = fixture(symbol);
    data.data[symbol].day.pop();
    data.data[symbol].day.unshift(["2026-11-27", "100", "100", "105", "95", "1"]);
    return data;
  });
  await app.run("loadData()");
  assert.match(app.elements["refresh-status"].innerHTML, /等待今日行情/);
  assert.equal(app.delays.at(-1), 30000);
});
