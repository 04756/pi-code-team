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

export interface AgentManagerObserver {
  onQueued(record: AgentRecord): void;
  onStarted(record: AgentRecord): void;
  onCompleted(record: AgentRecord): void;
}

export class AgentManager {
  private records = new Map<string, AgentRecord>();
  private queue: string[] = [];
  private running = 0;
  private maxConcurrent: number;
  private observer?: AgentManagerObserver;
  private counter = 0;

  constructor(maxConcurrent: number, observer?: AgentManagerObserver) {
    this.maxConcurrent = maxConcurrent;
    this.observer = observer;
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

  async spawn(config: AgentRunConfig): Promise<AgentRecord> {
    const id = `agent-${++this.counter}`;
    const record: AgentRecord = {
      id,
      name: config.agentName,
      task: config.task,
      status: "queued",
    };
    this.records.set(id, record);

    if (this.running >= this.maxConcurrent) {
      this.queue.push(id);
      this.observer?.onQueued(record);
    } else {
      await this.startAgent(id, config);
    }

    return record;
  }

  private async startAgent(id: string, config: AgentRunConfig): Promise<void> {
    const record = this.records.get(id);
    if (!record) return;

    record.status = "running";
    record.startedAt = Date.now();
    this.running++;
    this.observer?.onStarted(record);

    try {
      const result = await runAgent(config);
      record.result = result;
      record.status = result.exitCode === 0 && result.stopReason !== "error"
        && result.stopReason !== "aborted" ? "completed" : "error";
      record.completedAt = Date.now();
    } catch {
      record.status = "error";
      record.completedAt = Date.now();
    }

    this.running--;
    this.observer?.onCompleted(record);
    this.drain();
  }

  private drain(): void {
    while (this.queue.length > 0 && this.running < this.maxConcurrent) {
      const nextId = this.queue.shift()!;
      const record = this.records.get(nextId);
      if (!record) continue;

      // Build config from stored data — caller must have stored it
      // For pi-team, we store config alongside the record
      const config = (record as any).__config as AgentRunConfig | undefined;
      if (config) {
        this.startAgent(nextId, config);
      }
    }
  }

  /** Spawn and wait for completion (foreground).
   *  Used when PM wants to block until agent finishes. */
  async spawnAndWait(config: AgentRunConfig): Promise<AgentRecord> {
    const id = `agent-${++this.counter}`;
    const record: AgentRecord = {
      id,
      name: config.agentName,
      task: config.task,
      status: "running",
      startedAt: Date.now(),
    };
    this.records.set(id, record);

    // Store config for potential future access
    (record as any).__config = config;

    this.running++;
    this.observer?.onStarted(record);

    try {
      const result = await runAgent(config);
      record.result = result;
      record.status = result.exitCode === 0 && result.stopReason !== "error"
        && result.stopReason !== "aborted" ? "completed" : "error";
    } catch {
      record.status = "error";
    }

    record.completedAt = Date.now();
    this.running--;
    this.observer?.onCompleted(record);

    return record;
  }

  abortAll(): void {
    // The abort signal pattern is handled at the runAgent level.
    // Here we just mark queued agents as aborted.
    for (const id of this.queue) {
      const record = this.records.get(id);
      if (record) record.status = "aborted";
    }
    this.queue = [];
  }
}
