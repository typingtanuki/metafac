function plainRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function targetPattern(target, condition, subpath) {
  if (typeof target !== "string" || !target.startsWith("./dist/") || target.includes("\\") || target.split("/").includes("..")) {
    throw new Error(`Export '${subpath}' ${condition} target must be a safe package-relative dist path`);
  }
  const stars = (target.match(/\*/gu) ?? []).length;
  if (stars !== (subpath.includes("*") ? 1 : 0)) throw new Error(`Export '${subpath}' ${condition} target must match its wildcard shape`);
  if (condition === "types" && !target.endsWith(".d.ts")) throw new Error(`Export '${subpath}' types target must end in .d.ts`);
  if (condition === "import" && !target.endsWith(".js")) throw new Error(`Export '${subpath}' import target must end in .js`);
  return target;
}

function wildcardValues(pattern, files) {
  const [prefix, suffix] = pattern.split("*");
  const values = new Set();
  for (const file of files.keys()) {
    if (!file.startsWith(prefix) || !file.endsWith(suffix)) continue;
    const value = file.slice(prefix.length, file.length - suffix.length);
    if (value) values.add(value);
  }
  return values;
}

function assertTargetExists(subpath, condition, target, files) {
  if (!target.includes("*")) {
    if (!files.has(target.slice(2))) throw new Error(`Export '${subpath}' ${condition} target '${target}' is missing from the packed artifact`);
    return new Set();
  }
  const values = wildcardValues(target.slice(2), files);
  if (!values.size) throw new Error(`Export '${subpath}' ${condition} wildcard matches no packed files`);
  for (const value of values) {
    const candidate = target.slice(2).replace("*", value);
    if (!files.has(candidate)) throw new Error(`Export '${subpath}' ${condition} target '${candidate}' is missing from the packed artifact`);
  }
  return values;
}

/** Validates export conditions and confirms every wildcard target exists in the packed file list. */
export function assertPackageExports(exportsMap, packageFiles) {
  if (!plainRecord(exportsMap) || !packageFiles || typeof packageFiles.has !== "function") throw new Error("Package exports and file list must be records");
  const files = packageFiles;
  const entries = Object.entries(exportsMap);
  const entrypoints = [];
  if (!entries.length) throw new Error("Package must declare at least one export");
  for (const [subpath, conditions] of entries) {
    if (!subpath.startsWith("./") || (subpath.match(/\*/gu) ?? []).length > 1 || !plainRecord(conditions)) {
      throw new Error(`Export '${subpath}' must be a package subpath with a conditional target record`);
    }
    const names = Object.keys(conditions);
    if (names.some((name) => name !== "types" && name !== "import")) throw new Error(`Export '${subpath}' supports only ESM import and types conditions`);
    if (!names.includes("types") || !names.includes("import")) throw new Error(`Export '${subpath}' must declare types and import conditions`);
    if (names.indexOf("types") > names.indexOf("import")) throw new Error(`Export '${subpath}' types condition must precede import`);
    let wildcardTargets;
    for (const [condition, rawTarget] of Object.entries(conditions)) {
      const target = targetPattern(rawTarget, condition, subpath);
      const values = assertTargetExists(subpath, condition, target, files);
      if (subpath.includes("*")) {
        if (wildcardTargets && (wildcardTargets.size !== values.size || [...wildcardTargets].some((value) => !values.has(value)))) {
          throw new Error(`Export '${subpath}' type and import wildcards select different package files`);
        }
        wildcardTargets = values;
      }
    }
    if (subpath.includes("*")) {
      for (const value of wildcardTargets) entrypoints.push(subpath.replace("*", value));
    } else {
      entrypoints.push(subpath);
    }
  }
  return entrypoints.sort();
}
