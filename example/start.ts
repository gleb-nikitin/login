// Starts the whole example: the host, the second server and the Linux app. `bun example/start.ts`
export {};
for (const name of ["host", "second", "linux"]) {
  await import(`./${name}.ts`);
}
