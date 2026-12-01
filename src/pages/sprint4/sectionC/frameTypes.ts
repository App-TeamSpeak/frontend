export type FrameAction = 'panel' | 'exit' | 'more' | 'previousPage';

export type FrameNode = {
  classes: string;
  asset?: string;
  text?: string;
  heading?: boolean;
  announcement?: boolean;
  tile?: string;
  status?: boolean;
  chat?: 'input' | 'form' | 'send' | 'history';
  action?: FrameAction;
  children?: FrameNode[];
};
