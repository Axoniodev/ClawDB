"""Run each phase in a new process, using the public ROS 2 bridge client."""
import os
import sys
from clawdb_ros2 import ClawClient, SpatialMemoryRecord

client = ClawClient(os.environ["AXONIO_KEY"], os.environ["WORKSPACE"],
                    endpoint=os.environ["AXONIO_URL"] + "/api/v1",
                    store_name="fleet")
if sys.argv[1] == "observe":
    result = client.record_spatial_event(SpatialMemoryRecord(x=2, y=4, obstacle_type="blocked"))
    assert result["status"] == "stored", result.get("status")
    print(result["key"])
else:
    records = client.search_nearby(2, 4).records
    assert records and records[0].obstacle_type == sys.argv[1]
    assert (records[0].x, records[0].y) == (2, 4)
