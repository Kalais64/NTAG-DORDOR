/** `type@version` → nama queue pg-boss per handler; diisi modul lewat DI (PLATFORM-007). */
export class OutboxHandlerRegistry {
  private readonly queues = new Map<string, Set<string>>();

  register(typeAtVersion: string, queueName: string): void {
    const set = this.queues.get(typeAtVersion) ?? new Set<string>();
    this.queues.set(typeAtVersion, set.add(queueName));
  }

  queuesFor(typeAtVersion: string): readonly string[] {
    return [...(this.queues.get(typeAtVersion) ?? [])];
  }
}
