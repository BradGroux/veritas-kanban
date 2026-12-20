import { Skeleton } from '@mantine/core';
import type { TaskStatus } from '@veritas-kanban/shared';

interface Column {
  id: TaskStatus;
  title: string;
}

interface BoardLoadingSkeletonProps {
  columns: Column[];
}

export function BoardLoadingSkeleton({ columns }: BoardLoadingSkeletonProps) {
  return (
    <div
      role="status"
      aria-label="Loading board"
      className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4"
    >
      {columns.map((column) => (
        <div key={column.id} className="vk-kanban-column flex flex-col rounded-lg">
          <div className="flex items-center justify-between px-3 py-2">
            <Skeleton className="h-7 w-28 rounded-md" />
          </div>
          <div className="flex-1 p-2 space-y-2 min-h-[calc(100vh-200px)]">
            {[1, 2, 3].map((i) => (
              <div key={i} className="bg-card border border-border rounded-md p-3 space-y-2">
                <div className="flex items-start gap-2">
                  <Skeleton className="h-4 w-4 mt-0.5" />
                  <div className="flex-1 space-y-1">
                    <Skeleton className="h-4 w-full" />
                    <Skeleton className="h-3 w-2/3" />
                  </div>
                </div>
                <div className="flex gap-2">
                  <Skeleton className="h-5 w-16 rounded" />
                  <Skeleton className="h-5 w-12 rounded" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
