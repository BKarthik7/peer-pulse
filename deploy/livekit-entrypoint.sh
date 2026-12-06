#!/bin/sh
set -eu
umask 077
# IPv4 is explicit in the local cluster profile. Resolve this container/pod's own
# address, never a public discovery service or a neighboring private network.
peerpulse_media_ip=$(hostname -i)
peerpulse_media_ip=${peerpulse_media_ip%% *}
case "$peerpulse_media_ip" in
  ''|*[!0-9.]*) echo 'LiveKit requires an IPv4 container address' >&2; exit 1 ;;
esac
sed "s/__PEERPULSE_MEDIA_LOCAL_IP__/$peerpulse_media_ip/g" /etc/livekit.json > /tmp/livekit.json
exec /livekit-server --config /tmp/livekit.json --bind 0.0.0.0 --node-ip "${LIVEKIT_NODE_IP:-127.0.0.1}" "$@"
