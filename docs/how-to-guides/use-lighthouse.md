# Use Lighthouse web quality audits

**Use this guide when:** adding an optional Lighthouse audit to a composed project-validation workflow for a web project with a running application.

Set `lighthouse.url` in the target repository's `.software-factory.json` to the HTTP(S) URL of its built, running application:

```json
{
  "lighthouse": { "url": "http://localhost:4173" }
}
```

Install the Lighthouse CLI in the target project (for example, as a development dependency). When the generic project-validation action is composed into a workflow and this configuration is present, it invokes Lighthouse offline with headless Chrome and reports accessibility, performance, SEO, and best-practices scores. The registered technology feature workflows do not currently compose this generic validation action. A non-zero CLI exit fails validation. The application must already be running; the factory does not build or start it. Omit `lighthouse` to skip the check, including for non-web projects. An optional `timeoutMs` may be set from 1000 to 300000.
