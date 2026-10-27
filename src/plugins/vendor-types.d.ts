declare module "validate-npm-package-name" {
  type PackageNameValidation = { validForNewPackages: boolean; errors?: string[]; warnings?: string[] };
  function validateNpmPackageName(name: string): PackageNameValidation;
  export = validateNpmPackageName;
}
