// chart — a bar or line chart, drawn as SVG by ../chart.js.

import { h } from "../dom.js";
import { chartSvg } from "../chart.js";

export function render(node, ctx, env) {
  const c = node.chart;
  if (!c) return null;
  if (env.focus && c.type === "bar" && c.labels.length === 2 && c.series.length === 1) {
    const values = c.series[0].values;
    if (values.length === 2 && values.every(v => Number.isFinite(v) && v >= 0)) {
      return env.zoom("chart", comparison(c, values));
    }
  }
  const small = env.compact;
  const legend = c.series.length > 1 && h("div.ch-legend", {}, c.series.map((s, k) => h("span.ch-key", {}, h(`i.s${k + 1}`), s.name)));
  return env.zoom("chart", h("figure.chart.media-stop", {}, c.title && h("figcaption.ch-title", {}, c.title), legend, h("div.ch-plot", { html: chartSvg(c, small ? "small" : "full") })));
}

// Two readings fit beside their labels. The hatch shows the difference.
// Zoom still opens the full chart.
function comparison(chart, values) {
  const max = Math.max(...values, chart.domain?.[1] || 0) || 1;
  const low = Math.min(...values);
  const title = chart.title || chart.series[0].name;
  return h("figure.sw-comparison.media-stop", {},
    title && h("figcaption", {}, title),
    values.map((value, i) => [
      h("span", {}, chart.labels[i]),
      h("span.sw-rail", { "aria-hidden": "true" },
        h("i", { style: `width:${low / max * 100}%` }),
        h("i.extra", { style: `width:${(value - low) / max * 100}%` })),
      h("b", {}, value, chart.unit && " " + chart.unit),
    ]));
}
