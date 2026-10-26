# Use Lighthouse web quality audits

**Use this guide when:** a web project has a running application that should receive Lighthouse audits during feature validation.

Set `lighthouse.url` in the target repository's `.software-factory.json` to the HTTP(S) URL of its built, running application:

```json
{
  "lighthouse": { "url": "http://localhost:4173" }
}
```

Install the Lighthouse CLI in the project (for example, as a development dependency). When configured, the factory invokes it offline with headless Chrome and reports accessibility, performance, SEO, and best-practices scores. A non-zero CLI exit fails validation. The application must already be running; the factory does not build or start it. Omit `lighthouse` to skip the check, including for non-web projects. An optional `timeoutMs` may be set from 1000 to 300000.
