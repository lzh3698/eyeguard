import type { Page, Request } from 'playwright';
import type {
  CaptureConfig,
  CaptureResult,
  ConsoleIssue,
  NetworkIssue,
  PageErrorIssue,
} from '../types.js';
import { attachCapture } from '../capture/session.js';

export interface DialogRecord {
  type: string;
  message: string;
}

export interface ActivityMark {
  consoleErrors: number;
  pageErrors: number;
  networkFailures: number;
  requests: number;
  dialogs: number;
}

export interface ActivityDelta {
  consoleErrors: ConsoleIssue[];
  pageErrors: PageErrorIssue[];
  networkFailures: NetworkIssue[];
  dialogs: DialogRecord[];
  requests: number;
}

export interface ActivityMonitor {
  mark(): ActivityMark;
  since(mark: ActivityMark): ActivityDelta;
  result(): CaptureResult;
  dialogs(): DialogRecord[];
  dispose(): void;
}

export function attachActivity(page: Page, config: CaptureConfig): ActivityMonitor {
  const capture = attachCapture(page, config);
  let requests = 0;
  const dialogRecords: DialogRecord[] = [];

  const onRequestFinished = (request: Request): void => {
    // 只看交互触发的数据/导航请求，静态资源延迟完成不算“点击有反应”
    const type = request.resourceType();
    if (type === 'xhr' || type === 'fetch' || type === 'document') requests += 1;
  };
  const onDialog = (dialog: { type: () => string; message: () => string; dismiss: () => Promise<void> }): void => {
    dialogRecords.push({ type: dialog.type(), message: dialog.message() });
    void dialog.dismiss().catch(() => undefined);
  };

  page.on('requestfinished', onRequestFinished);
  page.on('dialog', onDialog);

  return {
    mark() {
      return {
        consoleErrors: capture.result.consoleErrors.length,
        pageErrors: capture.result.pageErrors.length,
        networkFailures: capture.result.networkFailures.length,
        requests,
        dialogs: dialogRecords.length,
      };
    },
    since(mark) {
      return {
        consoleErrors: capture.result.consoleErrors.slice(mark.consoleErrors),
        pageErrors: capture.result.pageErrors.slice(mark.pageErrors),
        networkFailures: capture.result.networkFailures.slice(mark.networkFailures),
        dialogs: dialogRecords.slice(mark.dialogs),
        requests: requests - mark.requests,
      };
    },
    result() {
      return capture.result;
    },
    dialogs() {
      return dialogRecords.slice();
    },
    dispose() {
      page.off('requestfinished', onRequestFinished);
      page.off('dialog', onDialog);
      capture.dispose();
    },
  };
}
