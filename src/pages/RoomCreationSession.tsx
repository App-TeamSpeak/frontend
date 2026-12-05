import { useLayoutEffect, useState, type ReactNode } from 'react';
import { useOptionalAuth } from '../auth/AuthContext';
import { firebaseAuth } from '../firebase';
import { createRoomOperation, RoomOperationContext } from './roomCreationState';

export function RoomCreationSession({ children }: { children: ReactNode }) {
  const uid = useOptionalAuth()?.user?.id;
  const identity = firebaseAuth.currentUser;
  const [session, setSession] = useState(() => ({ uid, identity, operation: createRoomOperation() }));
  if (session.uid !== uid || session.identity !== identity) {
    setSession({ uid, identity, operation: createRoomOperation() });
  }
  useLayoutEffect(() => {
    session.operation.setActive(true);
    return () => session.operation.setActive(false);
  }, [session]);
  return <RoomOperationContext.Provider value={session.operation}>{children}</RoomOperationContext.Provider>;
}
