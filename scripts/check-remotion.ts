import { checkCompatibility } from "../packages/rendrix/src/check-compatibility";

const { scannedFiles, issues } = await checkCompatibility(Bun.argv[2] ?? ".");
for (const { file, line, api, migration } of issues) {
  console.log(JSON.stringify({ file, line, api, reason: migration }));
}
console.error(`Scanned ${scannedFiles} files, found ${issues.length} migration findings. Review runtime behavior separately.`);
