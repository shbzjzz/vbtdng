const SCREEN_LABEL: Record<string, string> = {
  overview: "the risk overview dashboard",
  agent: "the chat",
  market: "the chart screen",
  signals: "the signals screen",
  paper: "the paper-trading screen",
  portfolio: "the portfolio screen",
  quant: "the backtest screen",
  backtest: "the backtest screen",
  journal: "the trade journal screen",
  connections: "the broker connections screen",
  settings: "the settings screen",
};

export function appContextLine(ctx: Record<string, unknown>): string | null {
  const view = typeof ctx.view === "string" ? ctx.view.trim().slice(0, 40) : "";
  const symbol =
    typeof ctx.symbol === "string" ? ctx.symbol.trim().toUpperCase().slice(0, 24) : "";
  const timeframe = typeof ctx.timeframe === "string" ? ctx.timeframe.trim().slice(0, 8) : "";
  if (!view && !symbol) return null;
  const screen = SCREEN_LABEL[view] ?? (view ? `the ${view} screen` : "the app");
  const open = symbol
    ? `${symbol}${timeframe ? ` on the ${timeframe} chart` : ""} open in ${screen}`
    : `${screen} open`;
  return [
    "## Where the user is in the app",
    `The user has ${open}.`,
    ...(symbol
      ? [
          '"This", "it", "this chart" and "this trade" refer to that instrument unless the message clearly names another one.',
        ]
      : []),
  ].join("\n");
}
