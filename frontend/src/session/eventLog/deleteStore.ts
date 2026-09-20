import { COTTAGE_DIR } from '../../config/constants';
import {
  chatSessionFile,
  legacyTraceFile,
  sessionEventsFile,
  traceFile,
} from '../../config/constants';
import { workspace } from '../../workspace/FileSystemWorkspace';

/** 删除会话相关的事件日志与旧快照/trace 文件 */
export const deleteSessionStoreFiles = async (sessionId: string): Promise<void> => {
  if (!workspace.isOpen) return;
  const relatives = [
    sessionEventsFile(sessionId),
    chatSessionFile(sessionId),
    traceFile(sessionId),
    legacyTraceFile(sessionId),
  ];
  for (const relative of relatives) {
    try {
      await workspace.deleteFile(`${COTTAGE_DIR}/${relative}`);
    } catch {
      // ignore
    }
  }
  for (const relative of [
    `sessions/${sessionId}/change-baselines`,
    `sessions/${sessionId}/runtime`,
  ]) {
    try {
      await workspace.deleteCottagePath(relative, { recursive: true });
    } catch {
      // 旧会话或从未产生对应数据时目录不存在。
    }
  }
};
