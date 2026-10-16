from dataclasses import dataclass


@dataclass
class Track:
    title: str
    seconds: int


class Playlist:
    def __init__(self) -> None:
        self._tracks: list[Track] = []

    def add(self, track: Track) -> None:
        self._tracks.append(track)

    def tracks(self) -> list[Track]:
        return self._tracks

    def duration_seconds(self) -> int:
        return sum(track.seconds for track in self._tracks)


def party_order(playlist: Playlist) -> list[Track]:
    tracks = playlist.tracks()
    tracks.sort(key=lambda track: track.seconds)
    for track in tracks:
        track.title = track.title.upper()
    return tracks
