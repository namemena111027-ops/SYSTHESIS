import { z } from "zod";

/**
 * Generative UI component protocol.
 *
 * Models may emit fenced blocks with the language tag `synthesis-ui` whose body is
 * JSON matching one of these schemas. The web client renders ONLY registered
 * components after schema validation; it never executes model-authored HTML or
 * JavaScript. Every data-bearing component carries a `source` describing where the
 * numbers came from (tool output, user file, model estimate…), so the UI can show
 * provenance instead of passing off invented data as real.
 */

const Id = z.string().min(1).max(64).optional();
const Title = z.string().max(200).optional();
const Source = z.string().max(300).optional();
const Action = z.enum(["copy", "download_csv", "download_svg"]);
const Actions = z.array(Action).max(4).optional();

export const ChartComponent = z.object({
  type: z.literal("chart"),
  id: Id,
  title: Title,
  chartType: z.enum(["line", "bar", "area", "scatter"]),
  xLabel: z.string().max(80).optional(),
  yLabel: z.string().max(80).optional(),
  unit: z.string().max(20).optional(),
  series: z
    .array(
      z.object({
        name: z.string().max(80),
        points: z.array(z.object({ x: z.union([z.number(), z.string().max(40)]), y: z.number().finite() })).min(1).max(2000),
      }),
    )
    .min(1)
    .max(8),
  source: Source,
  actions: Actions,
});

export const TableComponent = z.object({
  type: z.literal("table"),
  id: Id,
  title: Title,
  columns: z
    .array(z.object({ key: z.string().max(64), label: z.string().max(80), align: z.enum(["left", "right", "center"]).optional() }))
    .min(1)
    .max(20),
  rows: z.array(z.record(z.string(), z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]))).max(500),
  source: Source,
  actions: Actions,
});

export const FunctionPlotComponent = z.object({
  type: z.literal("function_plot"),
  id: Id,
  title: Title,
  /** Expressions in the variable x, evaluated client-side by a restricted math parser. */
  functions: z.array(z.object({ expr: z.string().min(1).max(200), label: z.string().max(80).optional() })).min(1).max(6),
  xMin: z.number().finite(),
  xMax: z.number().finite(),
  yMin: z.number().finite().optional(),
  yMax: z.number().finite().optional(),
});

export const TimelineComponent = z.object({
  type: z.literal("timeline"),
  id: Id,
  title: Title,
  items: z.array(z.object({ time: z.string().max(60), title: z.string().max(200), detail: z.string().max(1000).optional() })).min(1).max(100),
  source: Source,
});

export const StepsComponent = z.object({
  type: z.literal("steps"),
  id: Id,
  title: Title,
  items: z
    .array(z.object({ title: z.string().max(200), detail: z.string().max(1000).optional(), status: z.enum(["done", "active", "todo"]).optional() }))
    .min(1)
    .max(50),
});

export const StatCardsComponent = z.object({
  type: z.literal("stat_cards"),
  id: Id,
  items: z
    .array(z.object({ label: z.string().max(80), value: z.union([z.string().max(40), z.number()]), unit: z.string().max(20).optional(), note: z.string().max(120).optional() }))
    .min(1)
    .max(8),
  source: Source,
});

export const ComparisonComponent = z.object({
  type: z.literal("comparison"),
  id: Id,
  title: Title,
  options: z
    .array(
      z.object({
        name: z.string().max(80),
        pros: z.array(z.string().max(300)).max(10),
        cons: z.array(z.string().max(300)).max(10),
        verdict: z.string().max(300).optional(),
      }),
    )
    .min(2)
    .max(6),
});

export const CalloutComponent = z.object({
  type: z.literal("callout"),
  id: Id,
  tone: z.enum(["info", "warning", "success"]),
  title: Title,
  body: z.string().max(2000),
});

export const UiComponent = z.discriminatedUnion("type", [
  ChartComponent,
  TableComponent,
  FunctionPlotComponent,
  TimelineComponent,
  StepsComponent,
  StatCardsComponent,
  ComparisonComponent,
  CalloutComponent,
]);
export type UiComponent = z.infer<typeof UiComponent>;
export type ChartComponent = z.infer<typeof ChartComponent>;
export type TableComponent = z.infer<typeof TableComponent>;
export type FunctionPlotComponent = z.infer<typeof FunctionPlotComponent>;

export const UI_FENCE_LANG = "synthesis-ui";

export type UiParseResult = { ok: true; component: UiComponent } | { ok: false; error: string };

export function parseUiBlock(body: string): UiParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch (e) {
    return { ok: false, error: `JSON 解析失敗：${(e as Error).message}` };
  }
  const parsed = UiComponent.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return { ok: false, error: `元件規格不符：${first ? `${first.path.join(".")} ${first.message}` : "unknown"}` };
  }
  return { ok: true, component: parsed.data };
}

/** Short protocol description injected into system prompts. Kept stable for prompt caching. */
export const UI_PROTOCOL_PROMPT = `When structured visuals genuinely help, you may emit at most a few fenced code blocks with language tag \`${UI_FENCE_LANG}\` containing ONE JSON object each. Allowed "type" values and required fields:
- chart: chartType ("line"|"bar"|"area"|"scatter"), series:[{name, points:[{x, y}]}], optional title, xLabel, yLabel, unit, source
- table: columns:[{key,label}], rows:[{<key>: value}], optional title, source
- function_plot: functions:[{expr, label?}] using variable x (e.g. "sin(x)", "x^2 - 2*x"), xMin, xMax, optional yMin, yMax
- timeline: items:[{time, title, detail?}]
- steps: items:[{title, detail?, status?}]
- stat_cards: items:[{label, value, unit?, note?}], optional source
- comparison: options:[{name, pros:[], cons:[], verdict?}] (2-6 options)
- callout: tone ("info"|"warning"|"success"), body, optional title
Rules: only use numbers that come from the conversation, tool results, or clearly-labelled estimates; always set "source" for data-bearing components (e.g. "tool:run_python", "user file", "model estimate"). Never emit HTML or JavaScript.`;
