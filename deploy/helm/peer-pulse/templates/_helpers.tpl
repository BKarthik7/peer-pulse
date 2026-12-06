{{- define "pulse.name" -}}
{{- printf "%s-peer-pulse" .Release.Name | trunc 52 | trimSuffix "-" -}}
{{- end -}}
{{- define "pulse.labels" -}}
app.kubernetes.io/name: peer-pulse
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | quote }}
{{- end -}}
{{- define "pulse.security" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
capabilities:
  drop: [ALL]
{{- end -}}
