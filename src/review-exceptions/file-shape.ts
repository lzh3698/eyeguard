/** 例外文件根节点与基础结构校验：畸形输入统一返回可读原因，不抛 TypeError。 */
export function exceptionFileProblem(file: unknown, project: string): string | undefined {
  if (!file || typeof file !== 'object' || Array.isArray(file)) {
    return '例外文件根节点必须是对象';
  }
  const record = file as { schema?: unknown; project?: unknown; exceptions?: unknown };
  if (record.schema !== 'eyeguard.review-exceptions/1' || record.project !== project) {
    return `例外文件 schema 或项目不匹配（schema=${record.schema ?? '缺失'}，project=${record.project ?? '缺失'}）`;
  }
  if (!Array.isArray(record.exceptions)) {
    return '例外文件 exceptions 必须是数组';
  }
  return undefined;
}
