#[derive(Clone, Debug)]
pub struct Track {
    pub title: String,
    pub seconds: u32,
}

#[derive(Default)]
pub struct Playlist {
    tracks: Vec<Track>,
}

impl Playlist {
    pub fn add(&mut self, track: Track) {
        self.tracks.push(track);
    }

    pub fn tracks_mut(&mut self) -> &mut Vec<Track> {
        &mut self.tracks
    }

    pub fn duration_seconds(&self) -> u32 {
        self.tracks.iter().map(|track| track.seconds).sum()
    }
}

pub fn party_order(playlist: &mut Playlist) -> Vec<Track> {
    let tracks = playlist.tracks_mut();
    tracks.sort_by_key(|track| track.seconds);
    for track in tracks.iter_mut() {
        track.title = track.title.to_uppercase();
    }
    tracks.clone()
}
