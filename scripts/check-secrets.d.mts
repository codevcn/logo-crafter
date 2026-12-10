export interface SecretFinding {
  file: string;
  issue: string;
}

export interface SecretScanResult {
  root: string;
  scannedFiles: number;
  findings: SecretFinding[];
  passed: boolean;
  mechanism: string;
}

export function scanDirectorySecrets(targetRoot?: string): SecretScanResult;
