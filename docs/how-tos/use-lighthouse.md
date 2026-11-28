---

id: "use-lighthouse"
title: "Use Lighthouse web quality audits"
revision: 2
trailingNewlines: 1
description: "How-to for Use Lighthouse web quality audits; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Use Lighthouse web quality audits

**Use this guide when:** adding an optional Lighthouse audit to a composed project-validation workflow for a web project with a running application.

Set `lighthouse.url` in the target repository's `.software-factory.json` to the HTTP(S) URL of its built, running application:

```json
{
  "lighthouse": { "url": "http://localhost:4173" }
}
```

Install the Lighthouse CLI in the target project (for example, as a development dependency). When a caller composes the generic project-validation action into a workflow and provides this configuration, it invokes Lighthouse offline with headless Chrome and reports accessibility, performance, SEO, and best-practices scores. The check runs only when explicitly composed. A non-zero CLI exit fails validation. The application must already be running; the factory does not build or start it. Omit `lighthouse` to skip the check, including for non-web projects. An optional `timeoutMs` may be set from 1000 to 300000.
