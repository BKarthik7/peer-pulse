import { chmod, chown, copyFile, mkdir } from 'node:fs/promises';

// This short-lived operator container adapts host-owned private files to the
// service UID. Runtime containers receive their own leaf key and the public CA.
for (const name of ['elasticsearch', 'logstash', 'kibana']) {
  const target = `/target/${name}`;
  await mkdir(target, { recursive: true });
  for (const file of ['tls.crt', 'tls.key', 'ca.crt']) {
    const source = file === 'ca.crt' ? '/source/ca.crt' : `/source/${name}/${file}`;
    const destination = `${target}/${file}`;
    await copyFile(source, destination);
    await chmod(destination, 0o400);
    await chown(destination, 1000, 0);
  }
  await chmod(target, 0o700);
  await chown(target, 1000, 0);
}
await chown('/target/fluent-bit', 65532, 65532);
await chmod('/target/fluent-bit', 0o700);
await mkdir('/target/prometheus', { recursive: true });
await copyFile('/source/prometheus.token', '/target/prometheus/token');
await chmod('/target/prometheus/token', 0o400);
await chown('/target/prometheus/token', 65534, 65534);
await chmod('/target/prometheus', 0o700);
await chown('/target/prometheus', 65534, 65534);
