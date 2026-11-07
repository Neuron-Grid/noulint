export type Track = { title: string; seconds: number };

export class Playlist {
    private readonly tracks: Track[] = [];

    add(track: Track): void {
        this.tracks.push(track);
    }

    getTracks(): Track[] {
        return this.tracks;
    }

    durationSeconds(): number {
        return this.tracks.reduce((sum, track) => sum + track.seconds, 0);
    }
}

export const partyOrder = (playlist: Playlist): Track[] => {
    const tracks = playlist.getTracks();
    tracks.sort((left, right) => left.seconds - right.seconds);
    for (const track of tracks) track.title = track.title.toUpperCase();
    return tracks;
};
