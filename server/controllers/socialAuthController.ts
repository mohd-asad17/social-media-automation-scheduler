import type { Request, Response } from "express"
import zernio from "../config/zernio.js";
import { User } from "../models/User.js";
import { Account } from "../models/Account.js";
import type { AuthRequest } from "../middlewares/authMiddleware.js";

const getOrCreateZernioProfile = async (user: any): Promise<string> => {
    const externalId = user._id.toString();

    // Find this customer's profile, not the first
    // profile in the Zernio workspace.
    const result = await zernio.profiles.listProfiles({
        query: { externalId }
    });

    const data = result.data as any;

    const profiles = Array.isArray(data)
        ? data
        : data.profiles || [];

    const existingProfile = profiles.find(
        (profile: any) => profile.externalId === externalId
    );

    if (existingProfile) {
        const profileId =
            existingProfile._id || existingProfile.id;

        await User.findByIdAndUpdate(user._id, {
            zernioProfileId: profileId
        });

        return profileId;
    }

    // Create a profile dedicated to this application user.
    const created = await zernio.profiles.createProfile({
        body: {
            name: `${user.name || user.email}'s workspace`,
            externalId
        } as any
    });

    const profileData = created.data as any;
    const profile = profileData.profile || profileData;

    const profileId = profile?._id || profile?.id;

    if (!profileId) {
        throw new Error("Zernio profile creation failed");
    }

    await User.findByIdAndUpdate(user._id, {
        zernioProfileId: profileId
    });

    return profileId;
};
// Generate OAuth authorization URL
// GET /api/auth/:platform

export const generateAuthUrl = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
        const {platform} = req.params;
        const profileId = await getOrCreateZernioProfile(req.user);

        const origin = req.headers.origin;
        const redirectUrl = `${origin}/accounts`;

        const result = await zernio.connect.getConnectUrl({
            path: {platform: platform as any},
            query: {
                profileId,
                redirect_url: redirectUrl
            }
        })
        const data = result.data as any;
        console.log("getConnectUrl response:", JSON.stringify(data, null, 2));

        const authUrl = data.authUrl;
        if(!authUrl) {
            throw new Error(`Zernio return no authUrl. Full response: ${JSON.stringify(data)}`);
        }

        res.json({
            url: authUrl
        })
    } catch(error: any){
        res.status(500).json({
            message: error.message || "Server error"
        })
    }
}

// Sync connected accounts from zernio into MongoDB
// GET /api/auth/sync
export const syncAccounts = async(req: AuthRequest, res: Response): Promise<void> => {
    try {
        const profileId = await getOrCreateZernioProfile(req.user);
        const result = await zernio.accounts.listAccounts({
            query: {
                profileId
             } as any
        })

        const data = result.data as any;
        const zernioAccounts: any[] = data.accounts || (Array.isArray(data) ? data : []);
        const supportedPlatforms = ["twitter", "linkedin", "facebook", "instagram"];
        const syncAccounts  = [];

        for(const zAccount of zernioAccounts) {
            const zid = zAccount._id || zAccount.id;
            if(!zid){
                console.warn("Skipping account with no ID:", zAccount);
                continue;
            }

            const rawPlatform = (zAccount.platform || zAccount.type || "").toLowerCase();
            const normalizePlatform = supportedPlatforms.find((p) => rawPlatform.includes(p));

            if(!normalizePlatform) {
                console.warn(`Skipping unsupported platform: "${rawPlatform}"`);
                continue;
            }

            const account = await Account.findOneAndUpdate({
        user: req.user._id,
        zernioAccountId: zid
    },
    {
        $set: {
            platform: normalizePlatform,
            handle:
                zAccount.displayName ||
                zAccount.username ||
                zAccount.handle ||
                "Unknown",

            zernioAccountId: zid,
            status: "connected",

            avatarUrl:
                zAccount.profilePicture ||
                zAccount.avatarUrl ||
                zAccount.picture ||
                zAccount.profile_image_url
        }
    },
    {
        upsert: true,
        new: true,
        runValidators: true
    });

            syncAccounts.push(account);
        }
        res.json(syncAccounts);
    } catch(error: any ) {
        res.status(500).json({
            message: error.message || "Server error"
        });
    }
}
