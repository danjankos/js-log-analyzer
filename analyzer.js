const fs = require('node:fs');
const readline = require('node:readline');

const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE']);
const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function parseLine(line) {
  const fields = line.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [timestamp, method, requestPath, rawStatus, rawDuration] = fields;
  if (!timestampPattern.test(timestamp)) return null;
  const milliseconds = Date.parse(timestamp);
  if (!Number.isFinite(milliseconds)) return null;
  if (new Date(milliseconds).toISOString() !== timestamp.replace('Z', '.000Z')) return null;
  if (!methods.has(method) || !requestPath.startsWith('/')) return null;
  if (!/^\d{3}$/.test(rawStatus)) return null;
  const status = Number(rawStatus);
  const duration = Number(rawDuration);
  if (status < 100 || status > 599) return null;
  if (!Number.isFinite(duration) || duration < 0) return null;
  return { requestPath, status, duration };
}

async function analyze(lines, top = 5) {
  if (!Number.isSafeInteger(top) || top <= 0) throw new Error('热门路径数量必须是正整数');
  let totalRequests = 0;
  let invalidLines = 0;
  let errorRequests = 0;
  let averageDuration = 0;
  const statusCounts = {};
  const pathCounts = new Map();

  for await (const line of lines) {
    if (!line.trim()) continue;
    const entry = parseLine(line);
    if (!entry) {
      invalidLines += 1;
      continue;
    }
    totalRequests += 1;
    if (entry.status >= 400) errorRequests += 1;
    statusCounts[entry.status] = (statusCounts[entry.status] || 0) + 1;
    pathCounts.set(entry.requestPath, (pathCounts.get(entry.requestPath) || 0) + 1);
    // 在线均值保留当前平均值，省去全部耗时记录并避免求和溢出。
    averageDuration += (entry.duration - averageDuration) / totalRequests;
  }

  const rankedPaths = [...pathCounts.entries()].sort((left, right) => {
    const difference = right[1] - left[1];
    if (difference !== 0) return difference;
    return left[0].localeCompare(right[0], 'en');
  });
  const errorRate = totalRequests === 0 ? 0 : errorRequests / totalRequests * 100;
  return {
    totalRequests,
    invalidLines,
    averageDurationMs: Number(averageDuration.toFixed(2)),
    errorRatePercent: Number(errorRate.toFixed(2)),
    statusCounts,
    topPaths: rankedPaths.slice(0, top).map(([requestPath, count]) => ({ path: requestPath, count })),
  };
}

async function analyzeFile(file, top) {
  const input = fs.createReadStream(file, { encoding: 'utf8' });
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  try {
    return await analyze(lines, top);
  } finally {
    lines.close();
    input.destroy();
  }
}

async function main(args = process.argv.slice(2)) {
  if (args.length === 0 || args[0] === '--help') {
    console.log('用法：node analyzer.js 日志路径 [--top 数量] [--json]');
    return 0;
  }
  try {
    const file = args[0];
    let top = 5;
    let jsonOutput = false;
    for (let index = 1; index < args.length; index += 1) {
      if (args[index] === '--json') {
        jsonOutput = true;
      } else if (args[index] === '--top') {
        const value = args[index + 1];
        if (!value || !/^\d+$/.test(value)) throw new Error('--top 后需要填写正整数');
        top = Number(value);
        index += 1;
      } else {
        throw new Error('未知选项 ' + args[index]);
      }
    }
    if (!Number.isSafeInteger(top) || top <= 0) throw new Error('热门路径数量必须是正整数');
    const summary = await analyzeFile(file, top);
    if (jsonOutput) {
      console.log(JSON.stringify(summary, null, 2));
      return 0;
    }
    console.log('有效请求数：' + summary.totalRequests);
    console.log('损坏行数：' + summary.invalidLines);
    console.log('平均耗时：' + summary.averageDurationMs.toFixed(2) + ' ms');
    console.log('错误率：' + summary.errorRatePercent.toFixed(2) + '%');
    console.log('状态码统计');
    for (const [status, count] of Object.entries(summary.statusCounts)) {
      console.log('  ' + status + '  ' + count + ' 次');
    }
    console.log('热门路径');
    for (const entry of summary.topPaths) {
      console.log('  ' + entry.path + '  ' + entry.count + ' 次');
    }
    return 0;
  } catch (error) {
    console.error('错误：' + error.message);
    return 1;
  }
}

module.exports = { parseLine, analyze, analyzeFile };

if (require.main === module) {
  main().then(code => { process.exitCode = code; });
}
