import { Injectable, inject } from '@angular/core';
import { Firestore, collection, collectionData, deleteDoc, doc, docData, query, setDoc, where } from '@angular/fire/firestore';
import { Observable } from 'rxjs';
import { PresidentTerm, SvsMatchup, SvsRotation } from '../models/svs.model';

type Editable<T> = Omit<T, 'id' | 'stateId' | 'updatedAt' | 'updatedBy'>;

/** Firestore rejects `undefined` field values, so optional fields left blank are dropped instead. */
function defined<T extends object>(data: T): T {
  return Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) as T;
}

@Injectable({ providedIn: 'root' })
export class SvsService {
  private firestore = inject(Firestore);

  matchups$(stateId: string): Observable<SvsMatchup[]> {
    const q = query(collection(this.firestore, 'svs_matchups'), where('stateId', '==', stateId));
    return collectionData(q, { idField: 'id' }) as Observable<SvsMatchup[]>;
  }

  presidents$(stateId: string): Observable<PresidentTerm[]> {
    const q = query(collection(this.firestore, 'svs_presidents'), where('stateId', '==', stateId));
    return collectionData(q, { idField: 'id' }) as Observable<PresidentTerm[]>;
  }

  rotation$(stateId: string): Observable<SvsRotation | undefined> {
    return docData(doc(this.firestore, `svs_rotation/${stateId}`)) as Observable<SvsRotation | undefined>;
  }

  /** Creates (no `id`) or replaces a matchup. Full overwrite so clearing `notes` actually clears it. */
  async saveMatchup(stateId: string, id: string | undefined, data: Editable<SvsMatchup>, updatedBy: string): Promise<string> {
    const docId = id ?? `${stateId}-${data.battleAt}`;
    await setDoc(doc(this.firestore, `svs_matchups/${docId}`), { ...defined(data), stateId, updatedAt: Date.now(), updatedBy });
    return docId;
  }

  async deleteMatchup(id: string): Promise<void> {
    await deleteDoc(doc(this.firestore, `svs_matchups/${id}`));
  }

  async savePresident(stateId: string, id: string | undefined, data: Editable<PresidentTerm>, updatedBy: string): Promise<void> {
    const docId = id ?? `${stateId}-${data.startAt}`;
    await setDoc(doc(this.firestore, `svs_presidents/${docId}`), { ...defined(data), stateId, updatedAt: Date.now(), updatedBy });
  }

  async deletePresident(id: string): Promise<void> {
    await deleteDoc(doc(this.firestore, `svs_presidents/${id}`));
  }

  async saveRotation(stateId: string, order: string[], updatedBy: string): Promise<void> {
    await setDoc(doc(this.firestore, `svs_rotation/${stateId}`), { stateId, order, updatedAt: Date.now(), updatedBy });
  }
}
