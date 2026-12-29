// 子プロセスが pid ファイルを書くのを待って読む共通ヘルパー。
//
// ファイルの作成と書き込みの間には空の瞬間があるため、存在ではなく中身が正の整数になるまで待つ。
// 空を Number() へ渡すと 0 になり、process.kill(0, …) が自分のプロセスグループ宛てになる。
import { readFileSync } from 'node:fs'

function parsePid(file) {
  let text
  try {
    text = readFileSync(file, 'utf8').trim()
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
  if (!/^[1-9]\d*$/.test(text)) return null
  const pid = Number(text)
  return Number.isSafeInteger(pid) ? pid : null
}

// intervalMs おきに最大 maxTries 回待つ。有効な pid を読めなければ null
export async function readPid(file, maxTries = 100, intervalMs = 20) {
  let pid = parsePid(file)
  for (let i = 0; i < maxTries && pid === null; i++) {
    await new Promise((r) => setTimeout(r, intervalMs))
    pid = parsePid(file)
  }
  return pid
}
