use std::collections::VecDeque;

#[derive(Clone, Debug, PartialEq)]
pub struct Task {
    pub id: String,
    pub payload: String,
}

pub trait TaskQueue {
    /// Returns the next task without removing it from the queue.
    fn peek(&mut self) -> Option<Task>;
    /// Removes and returns the next task.
    fn take(&mut self) -> Option<Task>;
    fn size(&self) -> usize;
}

pub struct DequeTaskQueue {
    tasks: VecDeque<Task>,
}

impl TaskQueue for DequeTaskQueue {
    fn peek(&mut self) -> Option<Task> {
        self.tasks.front().cloned()
    }

    fn take(&mut self) -> Option<Task> {
        self.tasks.pop_front()
    }

    fn size(&self) -> usize {
        self.tasks.len()
    }
}

pub struct LeasedTaskQueue {
    pending: VecDeque<Task>,
}

impl TaskQueue for LeasedTaskQueue {
    fn peek(&mut self) -> Option<Task> {
        self.pending.pop_front()
    }

    fn take(&mut self) -> Option<Task> {
        self.pending.pop_front()
    }

    fn size(&self) -> usize {
        self.pending.len()
    }
}

pub fn next_task_id(queue: &mut dyn TaskQueue) -> Option<String> {
    queue.peek().map(|task| task.id)
}
