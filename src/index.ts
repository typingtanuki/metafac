const [prompt, repositoryPath] = process.argv.slice(2);

if (!prompt || !repositoryPath) {
  console.error('Usage: npm start -- "feature prompt" /path/to/repository');
  process.exitCode = 1;
} else {
  console.log(`Feature: ${prompt}\nRepository: ${repositoryPath}`);
}
