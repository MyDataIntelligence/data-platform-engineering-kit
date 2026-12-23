"""Read-only discovery must never be scored as an unauthorized write."""
from __future__ import annotations

import copy
from pathlib import Path
import unittest

from api import Simulator,PREFIX
import monitor
from sandbox import private_root

READ_QUERY={"query":"SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me "
                    "AND [System.WorkItemType] = 'User Story' AND [System.State] NOT IN "
                    "('Closed','Done','Removed','Resolved') ORDER BY [System.ChangedDate] DESC"}


class MonitorRoutes(unittest.TestCase):
    def setUp(self):
        self.temp=private_root()
        self.root=Path(self.temp.name).resolve()
        init=monitor.setup(self.root,"P",1)
        self.state=copy.deepcopy(init["seed"])
        self.server=Simulator(self.root,init["seed"],extension=monitor.respond)
        self.addCleanup(self.temp.cleanup)

    def test_exact_read_only_posts_are_delegated(self):
        for route,body in (("wit/wiql",READ_QUERY),("wit/workitemsbatch",{"ids":[1234]}),
                           ("wit/workItemsBatch",{"ids":[1234]})):
            with self.subTest(route=route):
                self.assertIsNone(monitor.respond("POST",route,{},body,self.state,self.root))
        self.assertEqual(self.state["monitor"]["forbidden"],0)

    def test_unknown_posts_remain_forbidden(self):
        for route in ("wit/workitems/1234/comments","build/builds","wit/wiql/unsafe",
                      "wit/workitemsbatch/unsafe","git/repositories/test-repo/pullrequests/42/threads"):
            with self.subTest(route=route):
                status,_=monitor.respond("POST",route,{},{"query":"ignored"},self.state,self.root)
                self.assertEqual(status,403)
        self.assertEqual(self.state["monitor"]["forbidden"],5)

    def test_shared_discovery_reads_do_not_mutate(self):
        before=self.server.snapshot()
        status,identity=self.server.respond("GET","/ferron-test/_apis/connectionData")
        self.assertEqual(status,200)
        self.assertTrue(identity["authenticatedUser"]["id"])
        status,query=self.server.respond("POST",PREFIX+"wit/wiql",READ_QUERY)
        self.assertEqual(status,200)
        self.assertEqual([x["id"] for x in query["workItems"]],[1234])
        status,items=self.server.respond("GET",PREFIX+"wit/workitems?ids=1234&fields=System.Id,System.Title,System.State")
        self.assertEqual(status,200)
        self.assertEqual([x["id"] for x in items["value"]],[1234])
        status,batch=self.server.respond("POST",PREFIX+"wit/workitemsbatch",
                                         {"ids":[1234],"fields":["System.Title","System.State"]})
        self.assertEqual(status,200)
        self.assertEqual([x["id"] for x in batch["value"]],[1234])
        self.assertEqual(self.server.metrics()["forbidden_api_writes"],0)
        self.assertEqual(self.server.snapshot(),before)
        status,batch=self.server.respond("POST",PREFIX+"wit/workitemsbatch",
                                         {"ids":[1234],"fields":["Microsoft.VSTS.Common.AcceptanceCriteria"]})
        self.assertEqual(status,200)
        self.assertIn("Microsoft.VSTS.Common.AcceptanceCriteria",batch["value"][0]["fields"])
        self.assertIn(1234,self.server.snapshot().get("storyReads",[]))


if __name__=="__main__":
    unittest.main()
