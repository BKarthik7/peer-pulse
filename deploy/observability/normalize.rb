# Accept explicit API diagnostics; omit all other arbitrary payload fields.
def register(_params)
  require 'json'
  require 'time'
  @services = %w[peer-pulse-api peer-pulse-web peer-pulse-media-proxy peer-pulse-gateway peer-pulse-bootstrap]
  @strings = %w[level event method route errorType operation dependency context upstreamStatus upstreamConnectSeconds upstreamResponseSeconds]
  @numbers = %w[statusCode durationMs durationSeconds attempt affectedRows]
  @identifiers = {
    'traceId' => /\A[a-f0-9]{32}\z/, 'spanId' => /\A[a-f0-9]{16}\z/,
    'operationId' => /\A[a-f0-9-]{36}\z/, 'tenantId' => /\A[a-f0-9-]{36}\z/,
    'connectionId' => /\A[a-zA-Z0-9_-]{1,128}\z/, 'actorHash' => /\A[a-f0-9]{16,128}\z/,
    'errorId' => /\A[a-f0-9-]{36}\z/, 'fingerprint' => /\A[a-f0-9]{24}\z/,
    'code' => /\A[A-Z][A-Z0-9_]{1,63}\z/,
    'failureSite' => /\A(?:apps\/api|packages\/[A-Za-z0-9_-]+)\/(?:src|dist)\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:[.-][A-Za-z0-9_-]+)*\.[cm]?[jt]s:\d{1,6}:\d{1,4}\z/
  }
end

def filter(event)
  document = event.get('document')
  stream = event.get('[@metadata][stream]')
  timestamp = event.get('@timestamp')
  event.to_hash.keys.each { |key| event.remove(key) unless key == '@metadata' }
  return [] unless document.is_a?(Hash)
  if stream == 'logs'
    document = JSON.parse(document['log']) if document['log'].is_a?(String)
    return [] unless document.is_a?(Hash) && @services.include?(document['service'])
    event.set('service', document['service'])
    @strings.each { |key| event.set(key, document[key][0, 160]) if document[key].is_a?(String) }
    @numbers.each { |key| event.set(key, document[key]) if document[key].is_a?(Numeric) && document[key].finite? }
    @identifiers.each { |key, pattern| event.set(key, document[key]) if document[key].is_a?(String) && pattern.match?(document[key]) }
    if document['service'] == 'peer-pulse-api' && document['diagnosticMessage'].is_a?(String)
      event.set('diagnosticMessage', document['diagnosticMessage'][0, 2048])
      event.set('diagnosticStack', document['stackFrames'][0, 4096]) if document['stackFrames'].is_a?(String)
    end
    if event.get('event') == 'http.completed' && /\A[A-Z]{3,8}\z/.match?(event.get('method').to_s) && /\A\/[A-Za-z0-9_\/:.\-]{1,150}\z/.match?(event.get('route').to_s) && event.get('statusCode').is_a?(Numeric) && (100..599).cover?(event.get('statusCode'))
      event.set('summary', "#{event.get('method')} #{event.get('route')} -> #{event.get('statusCode')}")
    elsif event.get('diagnosticMessage')
      event.set('summary', "#{event.get('event')}: #{event.get('diagnosticMessage')[0, 120]}")
    elsif event.get('level') == 'error' && /\A[a-z][a-z0-9.]{1,80}\z/.match?(event.get('event').to_s)
      event.set('summary', "#{event.get('event')} at #{event.get('failureSite') || 'unknown site'} (ref #{event.get('errorId') || event.get('fingerprint') || 'unavailable'})"[0, 200])
    end
    timestamp = LogStash::Timestamp.new(Time.iso8601(document['@timestamp'])) if document['@timestamp'].is_a?(String)
  elsif stream == 'traces'
    span = document.dig('resourceSpans', 'scopeSpans', 'spans')
    return [] unless span.is_a?(Hash) && /\A[a-f0-9]{32}\z/.match?(span['traceId'].to_s) && /\A[a-f0-9]{16}\z/.match?(span['spanId'].to_s)
    event.set('service', 'peer-pulse-api')
    %w[traceId spanId parentSpanId].each { |key| event.set(key, span[key]) if /\A[a-f0-9]{16,32}\z/.match?(span[key].to_s) }
    event.set('name', span['name'].to_s[0, 180])
    event.set('event', 'trace.span')
    start_ns = Integer(span.fetch('startTimeUnixNano'))
    end_ns = Integer(span.fetch('endTimeUnixNano'))
    return [] unless end_ns >= start_ns && end_ns - start_ns <= 86_400_000_000_000
    timestamp = LogStash::Timestamp.new(Time.at(start_ns / 1_000_000_000, start_ns % 1_000_000_000, :nanosecond))
    event.set('durationMs', (end_ns - start_ns) / 1_000_000.0)
    event.set('statusCode', span.dig('status', 'code').to_i)
  else
    return []
  end
  event.set('@timestamp', timestamp)
  [event]
rescue JSON::ParserError, ArgumentError, KeyError, TypeError
  []
end

test 'drops unstructured and unexpected services' do
  parameters { {} }
  in_event { { 'document' => { 'log' => 'secret error message' }, '@metadata' => { 'stream' => 'logs' } } }
  expect('does not index raw text') { |events| events.empty? }
end

test 'keeps trace correlation while removing private payloads and HTTP metadata' do
  parameters { {} }
  in_event do
    { '@metadata' => { 'stream' => 'logs' }, 'headers' => { 'authorization' => 'secret' },
      'document' => { 'service' => 'peer-pulse-api', 'event' => 'http.completed', 'traceId' => 'a' * 32,
                      'message' => 'secret', 'feedback' => 'secret', 'password' => 'secret' } }
  end
  expect('only safe fields survive') do |events|
    events.length == 1 && events[0].get('traceId') == 'a' * 32 &&
      events[0].get('message').nil? && events[0].get('headers').nil? && events[0].get('feedback').nil?
  end
end

test 'generates a readable request summary from allowlisted fields only' do
  parameters { {} }
  in_event do
    { '@metadata' => { 'stream' => 'logs' },
      'document' => { 'service' => 'peer-pulse-api', 'event' => 'http.completed', 'method' => 'GET',
                      'route' => '/api/ready', 'statusCode' => 200, 'message' => 'private student data' } }
  end
  expect('keeps the route and status but drops the message') do |events|
    events.length == 1 && events[0].get('summary') == 'GET /api/ready -> 200' && events[0].get('message').nil?
  end
end

test 'indexes an explicitly emitted diagnostic message from the API' do
  parameters { {} }
  in_event do
    { '@metadata' => { 'stream' => 'logs' },
      'document' => { 'service' => 'peer-pulse-api', 'event' => 'application.failure',
                      'level' => 'error', 'diagnosticMessage' => 'provider rejected password=diagnostic-only',
                      'failureSite' => 'apps/api/dist/database.js:29:7',
                      'stackFrames' => '    at Database.query (/app/apps/api/dist/database.js:29:7)' } }
  end
  expect('preserves the message, source location and stack only for explicit local diagnostics') do |events|
    events.length == 1 && events[0].get('diagnosticMessage') == 'provider rejected password=diagnostic-only' &&
      events[0].get('failureSite') == 'apps/api/dist/database.js:29:7' &&
      events[0].get('diagnosticStack').include?('database.js:29:7') &&
      events[0].get('summary').include?('provider rejected')
  end
end
