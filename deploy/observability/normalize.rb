# Deliberately omit arbitrary messages, SQL, HTTP metadata and span attributes.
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
    'code' => /\A[A-Z][A-Z0-9_]{1,63}\z/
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
