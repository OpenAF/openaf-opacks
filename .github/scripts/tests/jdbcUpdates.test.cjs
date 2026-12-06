const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const vm = require('node:vm')

const sources = ['packageUpdates.js', 'jdbcUpdates.js'].map(file =>
  fs.readFileSync(path.join(__dirname, '..', file), 'utf8'))
const digest = data => crypto.createHash('sha1').update(data).digest('hex')

function fixture(t, { list = ['one', 'two'], build, shellOverride } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jdbc-updates-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const ok = (stdout = '') => ({ exitcode: 0, stdout, stderr: '' })
  const fail = stderr => ({ exitcode: 1, stdout: '', stderr })
  const calls = []

  function git(...args) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }

  function pack(dir, db, jar = 'driver-1.jar', version = '20260101', transitive = false) {
    const name = 'jdbc-' + db
    const base = path.join(dir, name)
    const files = { [name + '.js']: '// wrapper', 'LICENSES.txt': 'license', [jar]: 'driver bytes' }
    if (transitive) files['transitive.jar'] = 'transitive dependency'
    fs.mkdirSync(base, { recursive: true })
    for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(base, file), content)
    fs.writeFileSync(path.join(base, '.package.yaml'), JSON.stringify({
      name, version, files: ['.package.yaml', ...Object.keys(files)],
      filesHash: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, digest(v)]))
    }))
  }

  git('init', '-q')
  for (const db of ['one', 'two', 'not-listed']) pack(root, db, 'driver-1.jar', '20260101', db === 'two')
  fs.writeFileSync(path.join(root, 'unrelated'), 'leave alone')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'baseline')
  const context = vm.createContext({
    print: () => {},
    sha1: stream => digest(fs.readFileSync(stream.filename)),
    io: {
      fileExists: file => fs.existsSync(path.resolve(root, file)),
      mkdir: dir => fs.mkdirSync(path.resolve(root, dir), { recursive: true }),
      readFileYAML: file => JSON.parse(fs.readFileSync(path.resolve(root, file), 'utf8')),
      readFileStream: file => ({ filename: path.resolve(root, file), close() {} }),
      listFiles: dir => ({ files: fs.readdirSync(path.resolve(root, dir)).map(filename => {
        const filepath = path.resolve(root, dir, filename)
        const stat = fs.lstatSync(filepath)
        return { filename, filepath, isFile: stat.isFile(), size: stat.size }
      }) })
    },
    $sh: args => {
      let cwd = root
      return {
        pwd(dir) { cwd = path.resolve(root, dir); return this },
        get() {
          const injected = shellOverride?.(args)
          if (injected) return injected
          if (args[0] !== 'ojob-fixture') {
            const result = spawnSync(args[0], args.slice(1), { cwd, encoding: 'utf8' })
            return { exitcode: result.status, stdout: result.stdout, stderr: result.stderr }
          }
          if (args[2] === 'op=list') return ok(JSON.stringify(list.map(db => ({ db }))))
          assert.match(path.basename(cwd), /^\.jdbc-stage\./)
          assert.deepEqual(Array.from(args.slice(1, 3)), ['fake-job', 'op=builddir'])
          const db = args[3].slice(3)
          calls.push(db)
          assert.equal(args.length, 4)
          assert.equal(args[3], 'db=' + db)
          return build ? build({ db, cwd, pack, fail, ok }) : ok()
        }
      }
    }
  })
  for (const source of sources) vm.runInContext(source, context)
  return { root, git, calls, run: () => context.jdbcUpdates.rebuild('ojob-fixture', 'fake-job') }
}

test('bad list stops before any build or working-tree change', t => {
  for (const list of [[], ['one', 'one'], ['../one']]) {
    const f = fixture(t, { list })
    assert.throws(f.run, /JDBC driver/)
    assert.equal(f.git('status', '--porcelain'), '')
    assert.deepEqual(f.calls, [])
  }
})

test('child failure after one valid build leaves all original packs byte-for-byte unchanged', t => {
  const f = fixture(t, { build({ db, cwd, pack, fail, ok }) {
    if (db === 'two') return fail('driver lookup failed')
    pack(cwd, db, 'driver-2.jar')
    return ok()
  } })
  assert.throws(f.run, /driver lookup failed/)
  assert.deepEqual(f.calls, ['one', 'two'])
  assert.equal(f.git('status', '--porcelain'), '')
})

test('zero-exit child with missing output cannot promote a seeded manifest', t => {
  const f = fixture(t)
  assert.throws(f.run, /Incomplete or mismatched JDBC output/)
  assert.equal(f.git('status', '--porcelain'), '')
})

test('rejects truncated output even with a self-consistent generated manifest', t => {
  const f = fixture(t, { list: ['two'], build({ db, cwd, pack, ok }) {
    pack(cwd, db, 'driver-2.jar')
    return ok()
  } })
  assert.throws(f.run, /Incomplete or mismatched JDBC output/)
  assert.equal(f.git('status', '--porcelain'), '')
})

test('rejects a manifest hash mismatch', t => {
  const f = fixture(t, { build({ db, cwd, pack, ok }) {
    pack(cwd, db, 'driver-2.jar')
    fs.writeFileSync(path.join(cwd, 'jdbc-' + db, 'driver-2.jar'), 'changed after package generation')
    return ok()
  } })
  assert.throws(f.run, /Manifest hash mismatch/)
  assert.equal(f.git('status', '--porcelain'), '')
})

test('valid builds retain replacements and new packs, but ignore metadata churn', t => {
  const f = fixture(t, { list: ['one', 'two', 'new'], build({ db, cwd, pack, ok }) {
    pack(cwd, db, db === 'two' ? 'driver-1.jar' : 'driver-2.jar', '20261206', db === 'two')
    return ok()
  } })
  f.run()
  const status = f.git('status', '--porcelain', '--untracked-files=all')
  assert.match(status, /D jdbc-one\/driver-1.jar/)
  assert.match(status, /\?\? jdbc-one\/driver-2.jar/)
  assert.match(status, /\?\? jdbc-new\/driver-2.jar/)
  assert.doesNotMatch(status, /jdbc-two|not-listed|jdbc-stage|unrelated/)
})

test('a late promotion failure restores packages already moved', t => {
  const f = fixture(t, {
    build({ db, cwd, pack, ok }) { pack(cwd, db, 'driver-2.jar', '20261206', db === 'two'); return ok() },
    shellOverride(args) {
      if (args[0] === 'mv' && /^\.jdbc-stage\..+\/jdbc-two$/.test(args[3])) {
        return { exitcode: 1, stdout: '', stderr: 'simulated rename failure' }
      }
    }
  })
  assert.throws(f.run, /simulated rename failure/)
  assert.equal(f.git('status', '--porcelain'), '')
})
