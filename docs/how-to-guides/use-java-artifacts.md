# Verify JAR signatures and create native installers

**Use this guide when:** a JVM/KMP release should verify an existing signed JAR's signature integrity or create a native installer from an application input directory.

```ts
import {
  createJarSignatureVerificationStep,
  createJpackageInstallerStep,
} from "metafac/workflow/steps/code/java-artifacts";

const verifyLibrary = createJarSignatureVerificationStep({
  jarPath: "shared/build/libs/shared-1.0.0.jar",
});

const packageDesktopApp = createJpackageInstallerStep({
  inputDirectory: "desktop/build/package-input",
  mainJar: "desktop-app.jar",
  appName: "ExampleApp",
  appVersion: "1.0.0",
  mainClass: "com.example.Main",
  destinationDirectory: "dist/installer",
  format: "deb", // Linux; choose the native format for the host OS.
});
```

Compose the steps in a caller-owned workflow with `repositoryPath` input. The JAR path and jpackage input directory must resolve inside that Git repository. The JAR operation runs `jarsigner -verify -verbose -certs`, requires successful exit plus explicit `jar verified.` output, and binds the result to the JAR SHA-256 before and after verification. This verifies signature integrity only: it does not assess publisher identity or certificate trust.

`jpackage` accepts one native format for the current host: `exe`/`msi` on Windows, `dmg`/`pkg` on macOS, or `deb`/`rpm` on Linux. It packages the selected input directory and main JAR into a new destination directory whose parent must already exist, then records the generated installer SHA-256. The destination must not already exist or be inside the selected input directory. The operation exposes no signing, credential, upload, or publication options. It does not cross-compile installers; use a matching OS host and JDK containing `jpackage`.

Both tools run locally with bounded timeouts. Gradle/JVM builds that create the inputs remain separate caller-selected operations; these steps do not guess build tasks. Review project-controlled inputs and authorize local execution/output creation before use. A failed jpackage operation can leave its newly created destination with partial files; inspect it before cleanup or retry. Add generated output to `.gitignore` or intentionally review it.

Results are recorded under `JAVA_JAR_SIGNATURE_RESULTS` and `JPACKAGE_INSTALLER_RESULTS`. See the [step contract](../reference/steps/java-artifacts.md), [Oracle jarsigner documentation](https://docs.oracle.com/en/java/javase/21/docs/specs/man/jarsigner.html), and [Oracle jpackage documentation](https://docs.oracle.com/en/java/javase/21/docs/specs/man/jpackage.html).
