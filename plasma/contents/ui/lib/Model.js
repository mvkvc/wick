// Normalized provider-usage shape shared by every provider module and the UI
// — the same shape the GNOME version uses.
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
.pragma library

function window(used, limit, percent, resetsAt, label, unit) {
    return {
        used: used === undefined ? null : used,
        limit: limit === undefined ? null : limit,
        percent: percent === undefined ? null : percent,
        resetsAt: resetsAt === undefined ? null : resetsAt,
        label: label === undefined ? null : label,
        unit: unit === undefined ? 'tokens' : unit,
    };
}

function usage(o) {
    return {
        id: o.id,
        name: o.name,
        color: o.color,
        source: o.source,
        plan: o.plan === undefined ? null : o.plan,
        windows: {
            current: o.current === undefined ? null : o.current,
            weekly: o.weekly === undefined ? null : o.weekly,
            monthly: o.monthly === undefined ? null : o.monthly,
        },
        error: o.error === undefined ? null : o.error,
    };
}

function errorUsage(o) {
    return {
        id: o.id,
        name: o.name,
        color: o.color,
        source: o.source,
        plan: null,
        windows: {current: null, weekly: null, monthly: null},
        error: o.message,
    };
}
