/** Saved objects use fixed IDs so setup converges without duplicate dashboards. */
export function dashboardObjects() {
  const logs = 'pulse-logs';
  const indexReference = { name: 'kibanaSavedObjectMeta.searchSourceJSON.index', type: 'index-pattern', id: logs };
  const source = query => JSON.stringify({ indexRefName: indexReference.name, query: { language: 'kuery', query }, filter: [] });
  const visualizations = [
    ['requests', 'API requests', 'event:"http.completed" and service:"peer-pulse-api"', 'count'],
    ['errors', 'Application errors', 'level:"error" or statusCode >= 500', 'count'],
    ['latency', 'Mean API latency (ms)', 'event:"http.completed" and service:"peer-pulse-api"', 'avg'],
    ['media', 'Media handshakes', 'event:"media.handshake"', 'count'],
  ].map(([id, title, query, metric]) => ({
    type: 'visualization', id: `pulse-${id}`, references: [indexReference],
    attributes: {
      title, description: 'Self-hosted PeerPulse operational telemetry',
      visState: JSON.stringify({ title, type: 'metric', params: { addTooltip: true, addLegend: false, type: 'metric', metric: { percentageMode: false, useRanges: false, colorSchema: 'Green to Red', metricColorMode: 'None', colorsRange: [{ from: 0, to: 10000 }], labels: { show: true }, invertColors: false, style: { bgFill: '#000', bgColor: false, labelColor: false, subText: '', fontSize: 36 } } }, aggs: [{ id: '1', enabled: true, type: metric, schema: 'metric', params: metric === 'avg' ? { field: 'durationMs' } : {} }] }),
      uiStateJSON: '{}', version: 1,
      kibanaSavedObjectMeta: { searchSourceJSON: source(query) },
    },
  }));
  return [
    ...['logs', 'traces'].map(stream => ({ type: 'index-pattern', id: `pulse-${stream}`, attributes: { title: `pulse-${stream}-*`, timeFieldName: '@timestamp' } })),
    ...visualizations,
    {
      type: 'search', id: 'pulse-correlated-logs', references: [indexReference], attributes: {
        title: 'Correlated PeerPulse events', columns: ['summary', 'service', 'event', 'level', 'traceId', 'errorId', 'fingerprint'], sort: [['@timestamp', 'desc']],
        kibanaSavedObjectMeta: { searchSourceJSON: source('') },
      },
    },
    {
      type: 'dashboard', id: 'peer-pulse-operations',
      references: [...visualizations.map((object, index) => ({ name: `panel_${index}`, type: 'visualization', id: object.id })), { name: 'panel_logs', type: 'search', id: 'pulse-correlated-logs' }],
      attributes: {
        title: 'PeerPulse operations', description: 'Request volume, failures, API latency and screen-sharing handshakes. Filter by traceId or an error reference; operators can investigate both logs and trace data views.',
        timeRestore: false, optionsJSON: JSON.stringify({ useMargins: true }),
        panelsJSON: JSON.stringify([
          ...visualizations.map((_object, index) => ({ panelIndex: String(index), panelRefName: `panel_${index}`, type: 'visualization', gridData: { x: index * 12, y: 0, w: 12, h: 10, i: String(index) }, embeddableConfig: {} })),
          { panelIndex: 'logs', panelRefName: 'panel_logs', type: 'search', gridData: { x: 0, y: 10, w: 48, h: 20, i: 'logs' }, embeddableConfig: {} },
        ]),
        kibanaSavedObjectMeta: { searchSourceJSON: JSON.stringify({ query: { language: 'kuery', query: '' }, filter: [] }) },
      },
    },
  ];
}
