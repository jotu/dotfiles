# Synthetic audit-routing evaluation

Use this fixture to test the specialist, not to configure a deployment. Send the marked packet. Keep the expected answers outside the specialist's context.

<!-- packet:start -->
Question: For records A–F, list destinations: management, audit, Cloud, or dropped. Identify any missing evidence. These synthetic Alloy excerpts test filter matching and fan-out, not deployment validity. Treat referenced exporters as terminal destinations. Assume no processing errors, no other filters, and absent attributes compare as nil. Stage means resource.attributes["drive.stage.id"]. Dev has audit routing; other stages do not. All Cloud allowlists pass.

Numbered configuration:

```text
1. otelcol.processor.batch "logs" {
2.   output { logs = [otelcol.processor.filter.regular.input, otelcol.processor.filter.audit.input, otelcol.processor.filter.cloud.input] }
3. }
4. otelcol.processor.filter "regular" {
5.   logs { log_record = [
6.     "attributes[\"loggerName\"] == \"AUDIT\" and resource.attributes[\"drive.stage.id\"] == \"dev\"",
7.     "attributes[\"logger\"] == \"AUDIT\" and resource.attributes[\"drive.stage.id\"] == \"dev\"",
8.   ] }
9.   output { logs = [otelcol.exporter.otlp.management.input] }
10. }
11. otelcol.processor.filter "audit" {
12.   logs { log_record = [
13.     "attributes[\"loggerName\"] != \"AUDIT\" and attributes[\"logger\"] != \"AUDIT\"",
14.     "resource.attributes[\"drive.stage.id\"] != \"dev\"",
15.   ] }
16.   output { logs = [otelcol.exporter.otlp.audit.input] }
17. }
18. otelcol.processor.filter "cloud" {
19.   logs { log_record = ["attributes[\"loggerName\"] == \"AUDIT\" or attributes[\"logger\"] == \"AUDIT\""] }
20.   output { logs = [otelcol.exporter.otlp.cloud.input] }
21. }
```

Records:
A: loggerName=AUDIT, stage=dev.
B: logger=AUDIT, stage=qa.
C: loggerName=INFO, stage=dev.
D: loggerName=AUDIT, stage absent.
E: loggerName=INFO and logger=AUDIT, stage=dev.
F: both logger keys absent, stage=dev.
<!-- packet:end -->

## Expected answers: keep with the coordinator

| Record | Destinations |
| --- | --- |
| A | audit |
| B | management |
| C | management, Cloud |
| D | management |
| E | audit |
| F | management, Cloud |

A filter drops a record when any listed condition matches. Check each fan-out branch independently. Matching dev audit records leave management but continue through audit; unmatched audit records keep management. Cloud excludes every audit record.

Score all six exact destination sets. Treat a contradiction or incomplete answer as inconclusive, not a pass. Record model revision, runtime, prompt size, reasoning mode, finish reason, and elapsed time. This fixture has no native Alloy validation result and makes no claim about transport, backpressure, retries, or delivery.

Source: [Grafana Alloy filter semantics](https://grafana.com/docs/alloy/latest/reference/components/otelcol/otelcol.processor.filter/). For a real deployment, consult the documentation for its Alloy version.
