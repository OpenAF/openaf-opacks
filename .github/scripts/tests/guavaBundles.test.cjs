const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')
const root = path.resolve(__dirname, '../../..')
const consumers = ['S3', 'grpc', 'etcd3', 'plugin-Ignite', 'GCS']
const version = '33.8.0-jre'
function guavaFiles(folder) {
  return fs.readdirSync(path.join(root, folder), {recursive:true})
    .filter(p => /^guava-[\d.]+-(?:jre|android)\.jar$/.test(path.basename(p)))
}
function packageData(folder) {
  const file = path.join(root, folder, '.package.yaml')
  const result = spawnSync('/Applications/OpenAF/oaf', ['-c', `print(stringify(io.readFileYAML(${JSON.stringify(file)})))`], {encoding:'utf8', timeout:15000})
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout.trim())
}
test('all Guava consumers package exactly one JRE 33.8.0 and preserve package hashes', () => {
  for (const folder of consumers) {
    const jars = guavaFiles(folder)
    assert.deepEqual(jars, [`${folder === 'grpc' ? 'lib/' : ''}guava-${version}.jar`], folder)
    const pkg = packageData(folder)
    assert.ok(pkg.files.includes(jars[0]), `${folder}: JAR omitted from package`)
    for (const file of pkg.files) {
      const filePath = path.join(root, folder, file)
      assert.ok(fs.existsSync(filePath), `${folder}: packaged file missing: ${file}`)
      if (file !== '.package.yaml') assert.equal(pkg.filesHash[file], crypto.createHash('sha1').update(fs.readFileSync(filePath)).digest('hex'), `${folder}: package hash ${file}`)
    }
    const bytes = fs.readFileSync(path.join(root, folder, jars[0]))
    assert.equal(pkg.filesHash[jars[0]], crypto.createHash('sha1').update(bytes).digest('hex'), `${folder}: Guava hash`)
    assert.ok(fs.existsSync(path.join(root, folder, folder === 'grpc' ? 'lib/failureaccess-1.0.3.jar' : 'failureaccess-1.0.3.jar')), `${folder}: failureaccess missing`)
    assert.match(fs.readFileSync(path.join(root, folder, '.maven.yaml'), 'utf8'), /version:\s*33\.8\.0-jre/)
  }
})
test('Maven maintenance maps every Guava bundle consumer', () => {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'mavenMaintenance.json'), 'utf8'))
  assert.deepEqual(config.trackedPom['com.google.guava:guava'].consumers, consumers)
  assert.ok(config.trackedPom['com.google.guava:guava'].reason)
})
test('packaged JAR metadata reports the JRE artifact version', () => {
  for (const folder of consumers) {
    const jar = path.join(root, folder, folder === 'grpc' ? 'lib/guava-' + version + '.jar' : 'guava-' + version + '.jar')
    const out = spawnSync('unzip', ['-p', jar, 'META-INF/maven/com.google.guava/guava/pom.properties'], {encoding:'utf8'})
    assert.equal(out.status, 0, `${folder}: Maven metadata missing`)
    assert.match(out.stdout, /groupId=com\.google\.guava/)
    assert.match(out.stdout, /artifactId=guava/)
    assert.match(out.stdout, /version=33\.8\.0-jre/)
  }
})
test('all 120 mixed bundle Guava loading orders select the first actual code source', t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'guava-loader-'))
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}))
  const source = path.join(__dirname, 'fixtures/guava/ClassloaderOrderProbe.java')
  const compile = spawnSync('javac', ['-d', dir, source], {encoding:'utf8', timeout:30000})
  assert.equal(compile.status, 0, compile.stderr)
  const jars = consumers.map(folder => path.join(root, folder, folder === 'grpc' ? 'lib/guava-' + version + '.jar' : 'guava-' + version + '.jar'))
  const run = spawnSync('java', ['-cp', dir, 'ClassloaderOrderProbe', ...jars], {encoding:'utf8', timeout:30000})
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /PASS classload orders=120/)
})
