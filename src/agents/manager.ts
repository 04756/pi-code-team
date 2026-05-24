/**
 * Agent manager — agent lifecycle and concurrency control.
 *
 * Borrowed from @gotgenes/pi-subagents src/lifecycle/agent-manager.ts
 */

import type { AgentRunConfig, AgentRunResult } from "./runner";
import { runAgent } from "./runner";

export type AgentStatus = "queued" | "running" | "completed" | "error" | "aborted";

export interface AgentRecord {
  id: string;
  name: string;
  task: string;
  status: AgentStatus;
  result?: AgentRunResult;
  startedAt?: number;
  completedAt?: number;
}

export type AgentCompleteCallback = (record: AgentRecord) => void;

export class AgentManager {
  private records = new Map<string, AgentRecord>();
  private queue: string[] = [];
  private running = 0;
  private maxConcurrent: number;
  private counter = 0;

  constructor(maxConcurrent: number) {
    this.maxConcurrent = maxConcurrent;
  }

  setMaxConcurrent(n: number): void {
    this.maxConcurrent = n;
    this.drain();
  }

  getRecord(id: string): AgentRecord | undefined {
    return this.records.get(id);
  }

  getAllRecords(): AgentRecord[] {
    return Array.from(this.records.values());
  }

  /**
   * Spawn a background agent. Returns immediately with record.
   * onComplete is called when agent finishes.
   */
  spawn(config: AgentRunConfig, onComplete?: AgentCompleteCallback): AgentRecord | null {
    const id = `agent-${++this.counter}`;
    const record: AgentRecord = {
      id,
      name: config.agentName,
      task: config.task.slice(0, 80),
      status: "running",
      startedAt: Date.now(),
    };
    this.records.set(id, record);

    if (this.running >= this.maxConcurrent) {
      record.status = "queued";
      (record as any).__config = config;
      (record as any).__onComplete = onComplete;
      this.queue.push(id);
    } else {
      this.running++;
      this.startAgent(record, config, onComplete);
    }

    return record;
  }

  private startAgent(record: AgentRecord, config: AgentRunConfig, onComplete?: AgentCompleteCallback): void {
    // Fire and forget — don't block the caller
    runAgent(config)
      .then((result) => {
        record.result = result;
        record.status = result.exitCode === 0 && result.stopReason !== "error"
          && result.stopReason !== "aborted" ? "completed" : "error";
      })
      .catch(() => {
        record.status = "error";
      })
      .finally(() => {
        record.completedAt = Date.now();
        this.running--;
        onComplete?.(record);
        this.drain();
      });
  }

  private drain(): void {
    while (this.queue.length > 0 && this.running < this.maxConcurrent) {
      const nextId = this.queue.shift()!;
      const record = this.records.get(nextId);
      if (!record) continue;

      const config = (record as any).__config as AgentRunConfig | undefined;
      const onComplete = (record as any).__onComplete as AgentCompleteCallback | undefined;
      if (config) {
        record.status = "running";
        record.startedAt = Date.now();
        this.running++;
        this.startAgent(record, config, onComplete);
      }
    }
  }

  abortAll(): void {
    for (const id of this.queue) {
      const record = this.records.get(id);
      if (record) record.status = "aborted";
    }
    this.queue = [];
  }
}
