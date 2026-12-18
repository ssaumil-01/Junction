// Scheduled every 5 minutes (EventBridge Scheduler). Polling logic lands in task 2.10.
export const handler = async (): Promise<{ checked: number }> => {
  console.log('watcher tick');
  return { checked: 0 };
};
