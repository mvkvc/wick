// Normalized provider-usage shape shared by every provider module and the UI.
//
//   {
//     id, name, color, source, plan,
//     windows: {
//       current: <Window|null>,  // 5-hour rolling window — drives the panel bar
//       weekly:  <Window|null>,
//       monthly: <Window|null>,
//     },
//     error: string|null,
//   }
//
// where a Window is { used, limit, percent, resetsAt, label }. Any field may
// be null if the provider does not expose it; only `percent` is required to
// render a bar/row. `unit` is 'tokens' (default) or 'usd' for money values.

export function window(used, limit, percent, resetsAt = null, label = null, unit = 'tokens') {
    return {used, limit, percent, resetsAt, label, unit};
}

export function usage({id, name, color, source, plan = null, current = null, weekly = null, monthly = null, error = null}) {
    return {
        id, name, color, source, plan,
        windows: {current, weekly, monthly},
        error,
    };
}

export function errorUsage({id, name, color, source, message}) {
    return {
        id, name, color, source, plan: null,
        windows: {current: null, weekly: null, monthly: null},
        error: message,
    };
}
