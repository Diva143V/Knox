use std::time::Duration;

use crate::broker::BrokerResponse;
use crate::broker::client::BrokerClient;
use crate::broker::daemon::BrokerDaemon;
use crate::core::error::KnoxResult;
use crate::core::profile::{ProfileId, ProfilePaths};

pub fn run_broker_start(profile: &str, idle_timeout_secs: Option<u64>) -> KnoxResult<()> {
    let paths = ProfilePaths::resolve(ProfileId::sanitize(profile));
    let timeout = idle_timeout_secs.map(Duration::from_secs);
    let daemon = BrokerDaemon::open(paths, timeout)?;
    daemon.serve()
}

pub fn run_broker_status(profile: &str) -> KnoxResult<BrokerResponse> {
    let paths = ProfilePaths::resolve(ProfileId::sanitize(profile));
    let client = BrokerClient::connect(&paths)?;
    client.status()
}

pub fn run_broker_stop(profile: &str) -> KnoxResult<BrokerResponse> {
    let paths = ProfilePaths::resolve(ProfileId::sanitize(profile));
    let client = BrokerClient::connect(&paths)?;
    client.shutdown()
}
